import { AppDataSource } from '../config/data-source';
import { PaggpixConexao } from '../models/PaggpixConexao';
import { AppError } from '../utils/AppError';
import { cifrar, decifrar } from '../utils/cifra';

/** Endereço oficial da API pública do PaggPix. Fixo de propósito: as credenciais nunca vão para outro endereço. */
export const URL_API_PAGGPIX = 'https://public-api.paggpix.com';
/** Maior intervalo por busca (a tela pede de poucos em poucos dias). */
export const MAX_DIAS_PAGGPIX = 14;
const POR_PAGINA = 100;
const MAX_PAGINAS = 100;
const DATA_RE = /^\d{4}-\d{2}-\d{2}$/;

class ErroPaggpix extends Error {
  constructor(mensagem: string, public readonly transitorio = false) {
    super(mensagem);
    this.name = 'ErroPaggpix';
  }
}

interface PagamentoApi {
  pix_id?: string;
  external_id?: string | null;
  value?: string | number;
  receivable_value?: string | number | null;
  created?: string;
}
interface ListaApi {
  items?: PagamentoApi[];
  total?: number;
}

/** Um recebimento no formato que o Conciliador já entende (o mesmo que sai da leitura do relatório do PaggPix). */
export interface RecebimentoPaggpix {
  /** dd/mm/aaaa (Brasília) */
  data: string;
  /** HH:MM:SS (Brasília) */
  hora: string;
  /** A API não informa balcão/delivery nem operador: o Conciliador trata esses recebimentos como "sem canal". */
  tipo: null;
  semCanal: true;
  operador: null;
  operadorOriginal: '';
  status: 'PAGO';
  valor: number;
  /** O que a loja recebe, já sem a taxa do PaggPix (null se a API não informar). */
  valorLiquido: number | null;
  pixId: string;
  raw: string;
}

const repo = () => AppDataSource.getRepository(PaggpixConexao);
const dormir = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const doisDigitos = (n: number) => String(n).padStart(2, '0');

/** Instante UTC → data/hora de Brasília (UTC-3, sem horário de verão desde 2019). */
export function dataHoraBrasilia(iso: string): { data: string; hora: string } | null {
  const instante = Date.parse(iso);
  if (Number.isNaN(instante)) return null;
  const d = new Date(instante - 3 * 3600_000);
  return {
    data: `${doisDigitos(d.getUTCDate())}/${doisDigitos(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`,
    hora: `${doisDigitos(d.getUTCHours())}:${doisDigitos(d.getUTCMinutes())}:${doisDigitos(d.getUTCSeconds())}`,
  };
}

export class PaggpixService {
  /** Ajustes (os testes apontam para um servidor de mentira e encurtam as esperas). */
  static opcoes: { urlBase: string; fetchImpl?: typeof fetch; esperarMs: number; timeoutMs: number; maxTentativas: number } = {
    urlBase: URL_API_PAGGPIX,
    esperarMs: 1000,
    timeoutMs: 30_000,
    maxTentativas: 3,
  };

  // ------------------------------------------------------------- configuração

  static async obterConexao(organizacaoId: string) {
    const c = await repo().findOne({ where: { organizacaoId } });
    return c
      ? { configurada: true, clientIdFinal: c.clientIdFinal, atualizadoEm: c.atualizadoEm.toISOString() }
      : { configurada: false, clientIdFinal: null, atualizadoEm: null };
  }

  static async salvarConexao(organizacaoId: string, dados: { clientId?: string; clientSecret?: string }) {
    const existente = await repo().findOne({ where: { organizacaoId } });
    const clientId = dados.clientId?.trim();
    const clientSecret = dados.clientSecret?.trim();
    if (!existente && (!clientId || !clientSecret)) throw new AppError('Informe o Client ID e o Client Secret do PaggPix.', 422);
    const conexao = existente ?? repo().create({ organizacaoId });
    if (clientId) {
      conexao.clientIdCifrado = cifrar(clientId);
      conexao.clientIdFinal = clientId.slice(-4);
    }
    if (clientSecret) conexao.clientSecretCifrado = cifrar(clientSecret);
    await repo().save(conexao);
    return this.obterConexao(organizacaoId);
  }

  static async removerConexao(organizacaoId: string) {
    await repo().delete({ organizacaoId });
  }

  private static async credenciais(organizacaoId: string, sobrescrever: { clientId?: string; clientSecret?: string } = {}) {
    const salva = await repo().findOne({ where: { organizacaoId } });
    let clientId = sobrescrever.clientId?.trim();
    let clientSecret = sobrescrever.clientSecret?.trim();
    try {
      if (!clientId && salva) clientId = decifrar(salva.clientIdCifrado);
      if (!clientSecret && salva) clientSecret = decifrar(salva.clientSecretCifrado);
    } catch {
      throw new AppError('Não foi possível ler as credenciais salvas (a chave de cifra mudou). Informe-as de novo.', 422);
    }
    if (!clientId || !clientSecret) throw new AppError('Configure o Client ID e o Client Secret do PaggPix primeiro.', 422);
    return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
  }

  /** Confere se as credenciais funcionam (consulta a conta). Nunca lança por falha do PaggPix: devolve o motivo. */
  static async testarConexao(organizacaoId: string, dados: { clientId?: string; clientSecret?: string } = {}) {
    const autorizacao = await this.credenciais(organizacaoId, dados);
    const inicio = Date.now();
    try {
      await this.obter('/accounts/me', {}, autorizacao);
      return { ok: true, mensagem: 'Conexão com o PaggPix funcionando.', tempoMs: Date.now() - inicio };
    } catch (erro) {
      return { ok: false, mensagem: erro instanceof ErroPaggpix ? erro.message : 'Falha ao consultar o PaggPix.', tempoMs: Date.now() - inicio };
    }
  }

  // ------------------------------------------------------------------ chamadas

  private static async obter<T>(caminho: string, parametros: Record<string, string | number>, autorizacao: string): Promise<T> {
    const { urlBase, fetchImpl, esperarMs, timeoutMs, maxTentativas } = this.opcoes;
    const busca = new URLSearchParams(Object.entries(parametros).map(([k, v]): [string, string] => [k, String(v)]));
    const url = `${urlBase}${caminho}${busca.size ? `?${busca}` : ''}`;
    let ultimo: ErroPaggpix | null = null;
    for (let tentativa = 1; tentativa <= maxTentativas; tentativa++) {
      if (tentativa > 1) await dormir(esperarMs * 2 ** (tentativa - 2));
      try {
        const resposta = await (fetchImpl ?? fetch)(url, { headers: { Authorization: autorizacao, Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
        if (resposta.ok) return (await resposta.json()) as T;
        if (resposta.status === 401 || resposta.status === 403) throw new ErroPaggpix('O PaggPix recusou as credenciais (Client ID ou Client Secret incorretos, ou sem permissão).');
        if (resposta.status === 429 || resposta.status >= 500) {
          ultimo = new ErroPaggpix(`O PaggPix está indisponível ou limitando as consultas (HTTP ${resposta.status}). Tente de novo em instantes.`, true);
          continue;
        }
        const corpo = (await resposta.json().catch(() => ({}))) as { message?: unknown };
        throw new ErroPaggpix(`O PaggPix recusou a consulta (HTTP ${resposta.status}${typeof corpo.message === 'string' ? `: ${corpo.message}` : ''}).`);
      } catch (erro) {
        if (erro instanceof ErroPaggpix && !erro.transitorio) throw erro;
        ultimo = erro instanceof ErroPaggpix ? erro : new ErroPaggpix('Não foi possível falar com o PaggPix (sem conexão ou tempo esgotado). Tente de novo.', true);
      }
    }
    throw ultimo ?? new ErroPaggpix('Falha ao consultar o PaggPix.');
  }

  // ------------------------------------------------------------- recebimentos

  /**
   * Pagamentos PIX JÁ PAGOS (status DONE) criados nos dias `de`..`ate` (dias de Brasília, como no relatório),
   * já no formato do Conciliador. A data de referência é a de criação, igual à do relatório.
   */
  static async recebimentos(organizacaoId: string, de: string, ate: string) {
    if (!DATA_RE.test(de) || !DATA_RE.test(ate) || Number.isNaN(Date.parse(`${de}T12:00:00Z`)) || Number.isNaN(Date.parse(`${ate}T12:00:00Z`))) {
      throw new AppError('Informe as datas no formato aaaa-mm-dd.', 422);
    }
    const dias = Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 86_400_000) + 1;
    if (dias < 1) throw new AppError('A data final não pode ser anterior à inicial.', 422);
    if (dias > MAX_DIAS_PAGGPIX) throw new AppError(`Busque no máximo ${MAX_DIAS_PAGGPIX} dias por vez.`, 422);

    const autorizacao = await this.credenciais(organizacaoId);
    // Dia de Brasília = 03:00Z do dia até 03:00Z do dia seguinte.
    const inicio = `${de}T03:00:00.000Z`;
    const fim = new Date(Date.parse(`${ate}T03:00:00.000Z`) + 86_400_000).toISOString();
    const vistos = new Map<string, RecebimentoPaggpix>();
    try {
      for (let pagina = 0; pagina < MAX_PAGINAS; pagina++) {
        const lista = await this.obter<ListaApi>(
          '/payments',
          { status: 'DONE', start_date: inicio, end_date: fim, sort_by: 'created', sort_direction: 'ASC', take: POR_PAGINA, skip: pagina * POR_PAGINA },
          autorizacao,
        );
        const itens = Array.isArray(lista.items) ? lista.items : [];
        for (const item of itens) {
          const linha = this.converter(item);
          if (linha) vistos.set(linha.pixId, linha);
        }
        if (itens.length < POR_PAGINA) break;
        if (pagina === MAX_PAGINAS - 1) throw new ErroPaggpix('A busca passou do limite de páginas; reduza o período.');
      }
    } catch (erro) {
      // Falha do PaggPix não é falha de login do PharmaMind: 502 (a tela trata 401 como "sessão expirada").
      if (erro instanceof ErroPaggpix) throw new AppError(erro.message, 502);
      throw erro;
    }
    const recebimentos = [...vistos.values()];
    return {
      de,
      ate,
      total: recebimentos.length,
      valorTotal: Math.round(recebimentos.reduce((s, r) => s + r.valor, 0) * 100) / 100,
      recebimentos,
    };
  }

  private static converter(item: PagamentoApi): RecebimentoPaggpix | null {
    const valor = Number(item.value);
    const quando = item.created ? dataHoraBrasilia(item.created) : null;
    if (!item.pix_id || !quando || !Number.isFinite(valor)) return null;
    return {
      ...quando,
      tipo: null,
      semCanal: true,
      operador: null,
      operadorOriginal: '',
      status: 'PAGO',
      valor,
      valorLiquido: item.receivable_value == null || item.receivable_value === '' || !Number.isFinite(Number(item.receivable_value)) ? null : Number(item.receivable_value),
      pixId: item.pix_id,
      raw: `${quando.data}, ${quando.hora} PAGO R$ ${valor.toFixed(2)}`,
    };
  }
}
