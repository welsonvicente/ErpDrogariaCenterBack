import { AppError } from '../utils/AppError';
import { ClienteTrier, ErroTrier } from '../utils/trier/cliente';
import { EstoqueTrierService } from './EstoqueTrierService';

/** Maior intervalo por consulta: a tela pede de poucos em poucos dias para não deixar a requisição longa. */
export const MAX_DIAS_VENDAS_TRIER = 7;
const VENDAS_POR_PAGINA = 200;
const PARCELAS_POR_PAGINA = 500;
const MAX_PAGINAS_PARCELAS = 200;

interface ItemApi {
  valorTotalBruto?: number | null;
  valorTotalLiquido?: number | null;
}
interface VendaApi {
  numeroNota?: number;
  numeroNotaOrigem?: number | null;
  tipoCancelamento?: string | null;
  dataEmissao?: string;
  horaEmissao?: string;
  codigoVendedor?: number | null;
  entrega?: boolean | null;
  condicaoPagamento?: { codigo?: number; nome?: string } | null;
  itens?: ItemApi[] | null;
}
interface TransacaoApi {
  documentoFiscal?: number;
  nomeCartao?: string | null;
  idTransacaoPIX?: string | null;
  valorParcela?: number | null;
  valorTaxas?: number | null;
  valorTotal?: number | null;
}
interface LojaParcelasApi {
  transacoes?: TransacaoApi[] | null;
}

export type FormaPagamentoTrier = 'PIX' | 'CARTAO' | 'DINHEIRO' | 'CREDIARIO' | 'CHEQUE';

export interface PagamentoVendaTrier {
  forma: FormaPagamentoTrier;
  valor: number;
}

/** Uma venda no formato que o Conciliador já entende (o mesmo que sai da leitura do relatório detalhado). */
export interface VendaConciliacaoTrier {
  numero: string;
  /** Condição de pagamento da venda. Em pagamento dividido, vale o detalhe em `pagamentos`. */
  forma: FormaPagamentoTrier;
  /** Código do vendedor no Trier. */
  operador: string;
  tele: 'Sim' | '';
  isDev: boolean;
  /** Número da venda original, nas devoluções. */
  numeroOrigem: string | null;
  /** dd/mm/aaaa */
  data: string;
  /** HH:MM:SS */
  hora: string;
  /** Total líquido (o que o cliente pagou). */
  valor: number;
  valorBruto: number;
  descontoValor: number;
  descontoPercentual: number;
  valorLiquido: number;
  /** PIX/cartão vêm das parcelas do Trier; o que sobra do total é dinheiro (ou crediário, se a venda foi a prazo). */
  pagamentos: PagamentoVendaTrier[];
}

const centavos = (n: number) => Math.round(n * 100) / 100;
const soNumero = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** "GANHOU 15% DIN" → DINHEIRO, "GANHOU 10%-CART" → CARTAO. Nome desconhecido: decide pelas parcelas (ou dinheiro). */
export function formaDaCondicao(nome: string | null | undefined, pagamentosDasParcelas: PagamentoVendaTrier[]): FormaPagamentoTrier {
  const texto = (nome ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toUpperCase();
  if (/\bPIX\b/.test(texto)) return 'PIX';
  if (/CART/.test(texto)) return 'CARTAO';
  if (/CREDIARIO/.test(texto)) return 'CREDIARIO';
  if (/CHEQUE/.test(texto)) return 'CHEQUE';
  if (/DIN/.test(texto)) return 'DINHEIRO';
  const maior = [...pagamentosDasParcelas].sort((a, b) => b.valor - a.valor)[0];
  return maior?.forma ?? 'DINHEIRO';
}

const dataBr = (iso: string | undefined) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : '');
const horaBr = (hora: string | undefined) => (hora && /^\d{2}:\d{2}(:\d{2})?/.test(hora) ? (hora.length === 5 ? `${hora}:00` : hora.slice(0, 8)) : '00:00:00');

/** PIX e cartão que o Trier registrou para a venda; várias parcelas do mesmo cartão viram um pagamento só. */
function pagamentosEletronicos(transacoes: TransacaoApi[]): PagamentoVendaTrier[] {
  let pix = 0;
  let cartao = 0;
  for (const t of transacoes) {
    // parcela líquida + taxa = o quanto o cliente pagou naquela parcela (vale para à vista e parcelado)
    const valor = soNumero(t.valorParcela) + soNumero(t.valorTaxas) || soNumero(t.valorTotal);
    const ehPix = /^PIX$/i.test((t.nomeCartao ?? '').trim()) || !!t.idTransacaoPIX;
    if (ehPix) pix += valor;
    else cartao += valor;
  }
  const lista: PagamentoVendaTrier[] = [];
  if (pix > 0.004) lista.push({ forma: 'PIX', valor: centavos(pix) });
  if (cartao > 0.004) lista.push({ forma: 'CARTAO', valor: centavos(cartao) });
  return lista;
}

export function montarVendaConciliacao(venda: VendaApi, transacoes: TransacaoApi[], ehDevolucao: boolean): VendaConciliacaoTrier {
  const itens = venda.itens ?? [];
  const bruto = centavos(itens.reduce((s, i) => s + soNumero(i.valorTotalBruto), 0));
  const liquido = centavos(itens.reduce((s, i) => s + soNumero(i.valorTotalLiquido), 0));
  const eletronicos = ehDevolucao ? [] : pagamentosEletronicos(transacoes);
  const forma = formaDaCondicao(venda.condicaoPagamento?.nome, eletronicos);

  // Devolução: o relatório do Trier a lista com valores NEGATIVOS, sem desconto, e com a forma da venda devolvida como
  // único pagamento. Espelhamos isso para o conciliador tratar igual (conferido com um relatório real de 3 dias).
  if (ehDevolucao) {
    return {
      numero: String(venda.numeroNota ?? ''),
      forma,
      operador: venda.codigoVendedor != null ? String(venda.codigoVendedor) : '',
      tele: venda.entrega ? 'Sim' : '',
      isDev: true,
      numeroOrigem: venda.numeroNotaOrigem != null ? String(venda.numeroNotaOrigem) : null,
      data: dataBr(venda.dataEmissao),
      hora: horaBr(venda.horaEmissao),
      valor: -liquido,
      valorBruto: -bruto,
      descontoValor: 0,
      descontoPercentual: 0,
      valorLiquido: -liquido,
      pagamentos: liquido > 0.004 ? [{ forma, valor: liquido }] : [],
    };
  }

  const desconto = Math.max(0, centavos(bruto - liquido));
  const pagamentos: PagamentoVendaTrier[] = [...eletronicos];
  const resto = centavos(liquido - eletronicos.reduce((s, p) => s + p.valor, 0));
  // O resto não é PIX nem cartão: dinheiro (o troco não entra: é só o que passou do valor da venda). Venda a prazo: crediário.
  if (eletronicos.length > 0 && resto > 0.004) pagamentos.push({ forma: forma === 'CREDIARIO' || forma === 'CHEQUE' ? forma : 'DINHEIRO', valor: resto });

  return {
    numero: String(venda.numeroNota ?? ''),
    forma,
    operador: venda.codigoVendedor != null ? String(venda.codigoVendedor) : '',
    tele: venda.entrega ? 'Sim' : '',
    isDev: false,
    numeroOrigem: null,
    data: dataBr(venda.dataEmissao),
    hora: horaBr(venda.horaEmissao),
    valor: liquido,
    valorBruto: bruto,
    descontoValor: desconto,
    descontoPercentual: bruto > 0 ? centavos((desconto / bruto) * 100) : 0,
    valorLiquido: liquido,
    pagamentos,
  };
}

const DATA_RE = /^\d{4}-\d{2}-\d{2}$/;

export class ConciliadorTrierService {
  /**
   * Vendas do período (e as devoluções) lidas direto do Trier, com o PIX/cartão de cada uma, no formato do Conciliador.
   * `de` e `ate` são datas de Brasília (aaaa-mm-dd), inclusive. Só leitura.
   */
  static async vendas(organizacaoId: string, de: string, ate: string) {
    if (!DATA_RE.test(de) || !DATA_RE.test(ate) || Number.isNaN(Date.parse(`${de}T12:00:00Z`)) || Number.isNaN(Date.parse(`${ate}T12:00:00Z`))) {
      throw new AppError('Informe as datas no formato aaaa-mm-dd.', 422);
    }
    const dias = Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 86_400_000) + 1;
    if (dias < 1) throw new AppError('A data final não pode ser anterior à inicial.', 422);
    if (dias > MAX_DIAS_VENDAS_TRIER) throw new AppError(`Busque no máximo ${MAX_DIAS_VENDAS_TRIER} dias por vez.`, 422);

    const { cliente } = await EstoqueTrierService.clienteDe(organizacaoId);
    const janela = { dataEmissaoInicial: `${de}T00:00:00-0300`, dataEmissaoFinal: `${ate}T23:59:59-0300` };
    try {
      const vendas = await this.lerTodas<VendaApi>(cliente, '/integracao/venda/obter-v1', janela);
      const devolucoes = await this.lerTodas<VendaApi>(cliente, '/integracao/venda/cancelamento/obter-v1', janela);
      const transacoes = await this.lerParcelas(cliente, janela);

      const porDocumento = new Map<number, TransacaoApi[]>();
      for (const t of transacoes) {
        if (t.documentoFiscal == null) continue;
        porDocumento.set(t.documentoFiscal, [...(porDocumento.get(t.documentoFiscal) ?? []), t]);
      }
      const dentro = (v: VendaApi) => !!v.dataEmissao && v.dataEmissao.slice(0, 10) >= de && v.dataEmissao.slice(0, 10) <= ate;
      const linhas = [
        ...vendas.filter(dentro).map((v) => montarVendaConciliacao(v, porDocumento.get(v.numeroNota ?? -1) ?? [], false)),
        ...devolucoes.filter(dentro).map((v) => montarVendaConciliacao(v, [], true)),
      ].sort((a, b) => (a.data.split('/').reverse().join('') + a.hora).localeCompare(b.data.split('/').reverse().join('') + b.hora) || Number(a.numero) - Number(b.numero));

      return {
        de,
        ate,
        total: linhas.length,
        comPixOuCartao: linhas.filter((l) => !l.isDev && l.pagamentos.some((p) => p.forma === 'PIX' || p.forma === 'CARTAO')).length,
        devolucoes: linhas.filter((l) => l.isDev).length,
        vendas: linhas,
      };
    } catch (erro) {
      // Falha do Trier não é falha de login do PharmaMind: 502 (a tela trata 401 como "sessão expirada").
      if (erro instanceof ErroTrier) throw new AppError(erro.message, 502);
      throw erro;
    }
  }

  private static async lerTodas<T>(cliente: ClienteTrier, caminho: string, janela: Record<string, string>): Promise<T[]> {
    return cliente.todos<T>(caminho, janela, VENDAS_POR_PAGINA);
  }

  /** A API devolve as parcelas dentro de um objeto por loja (`transacoes`), não uma lista; pagina até a página vir incompleta. */
  private static async lerParcelas(cliente: ClienteTrier, janela: Record<string, string>): Promise<TransacaoApi[]> {
    const todas: TransacaoApi[] = [];
    for (let pagina = 0; pagina < MAX_PAGINAS_PARCELAS; pagina++) {
      const resposta = await cliente.obter<LojaParcelasApi | LojaParcelasApi[] | null>('/integracao/parcelas-cartao/obter-v1', {
        ...janela,
        primeiroRegistro: pagina * PARCELAS_POR_PAGINA,
        quantidadeRegistros: PARCELAS_POR_PAGINA,
      });
      const lojas = Array.isArray(resposta) ? resposta : resposta ? [resposta] : [];
      const daPagina = lojas.flatMap((l) => l?.transacoes ?? []);
      todas.push(...daPagina);
      if (daPagina.length < PARCELAS_POR_PAGINA) return todas;
    }
    throw new AppError('Parcelas de cartão demais para o período; busque menos dias.', 422);
  }
}
