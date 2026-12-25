import crypto from 'crypto';
import { AppDataSource } from '../config/data-source';
import { logger } from '../config/logger';
import { CieloExtcConexao } from '../models/CieloExtcConexao';
import { AppError } from '../utils/AppError';
import { cifrar, decifrar, segredoFiscal } from '../utils/cifra';
import {
  AmbienteCielo,
  baixarArquivo,
  ErroCielo,
  gerarLinks,
  LinkCielo,
  MaterialMtls,
  NOMES_TIPO_ARQUIVO,
  obterToken,
  OpcoesChamada,
  OpcoesDownload,
  ProcessoCielo,
  TIPOS_ARQUIVO_CIELO,
  TokenCielo,
} from '../utils/cielo/extc';
import { desempacotarArquivoCielo } from '../utils/cielo/desempacotar';

/** Maior intervalo por busca (a Cielo recusa períodos "fora da regra"; começamos conservadores). */
export const MAX_DIAS_CIELO = 31;
/** Maior período de vendas que o conciliador pede de uma vez (o mesmo do Trier e do PaggPix). */
export const MAX_DIAS_VENDAS_CIELO = 14;
const DATA_RE = /^\d{4}-\d{2}-\d{2}$/;
const AVISO_VENCIMENTO_DIAS = 30;

const repo = () => AppDataSource.getRepository(CieloExtcConexao);
const dormir = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Os segredos usam a chave própria do Monitor Fiscal (FISCAL_CHAVE), a mesma do certificado A1. */
const cifrarSeg = (texto: string) => cifrar(texto, segredoFiscal());
const decifrarSeg = (texto: string) => decifrar(texto, segredoFiscal());

export interface DadosConexaoCielo {
  ambiente?: AmbienteCielo;
  merchantCode?: string;
  clientId?: string;
  clientSecret?: string;
  hmacChave?: string;
  /** Certificado assinado (.cer): PEM ou DER em base64. */
  certificado?: string;
  /** Chave privada (.key) em PEM. */
  chavePrivada?: string;
}

export interface ArquivoCielo {
  tipo: number;
  nomeDoTipo: string;
  geradoEm: string;
  conteudo: Buffer;
}

// --------------------------------------------------------------- certificado

interface CertificadoLido {
  pem: string;
  validoAte: Date;
  assunto: string;
  x509: crypto.X509Certificate;
}

/** Aceita o .cer como PEM ou como DER (em base64). Devolve sempre PEM, sem tocar na chave. */
export function lerCertificadoCielo(entrada: string): CertificadoLido {
  const texto = entrada.trim();
  let x509: crypto.X509Certificate;
  let pem: string;
  try {
    if (texto.includes('-----BEGIN')) {
      x509 = new crypto.X509Certificate(texto);
      pem = texto.endsWith('\n') ? texto : `${texto}\n`;
    } else {
      x509 = new crypto.X509Certificate(Buffer.from(texto.replace(/\s+/g, ''), 'base64'));
      pem = x509.toString();
    }
  } catch {
    throw new AppError('Não consegui ler o certificado. Envie o arquivo .cer que a Cielo devolveu (texto PEM ou binário).', 422);
  }
  const validoAte = new Date(x509.validTo);
  const validoDe = new Date(x509.validFrom);
  if (validoAte.getTime() < Date.now()) throw new AppError(`Este certificado venceu em ${validoAte.toLocaleDateString('pt-BR')}. Peça um novo à Cielo.`, 422);
  if (validoDe.getTime() > Date.now()) throw new AppError(`Este certificado só vale a partir de ${validoDe.toLocaleDateString('pt-BR')}.`, 422);
  const cn = /(?:^|\n)CN=([^\n]+)/.exec(x509.subject)?.[1] ?? x509.subject.replace(/\n/g, ', ');
  return { pem, validoAte, assunto: cn.slice(0, 200), x509 };
}

/** A chave privada em PEM (PKCS#8 ou RSA). Devolve a chave pronta para conferir com o certificado. */
export function lerChavePrivadaCielo(entrada: string): { pem: string; chave: crypto.KeyObject } {
  try {
    const chave = crypto.createPrivateKey(entrada.trim());
    return { pem: chave.export({ type: 'pkcs8', format: 'pem' }).toString(), chave };
  } catch {
    throw new AppError('Não consegui ler a chave privada. Envie o arquivo .key gerado junto com o .csr (texto que começa com "-----BEGIN PRIVATE KEY-----").', 422);
  }
}

function conferirPar(certificado: crypto.X509Certificate, chave: crypto.KeyObject) {
  if (!certificado.checkPrivateKey(chave)) {
    throw new AppError('A chave privada não combina com este certificado. Use o .key gerado junto com o .csr que foi enviado à Cielo.', 422);
  }
}

// ------------------------------------------------------------------- serviço

export class CieloExtcService {
  /** Ajustes (os testes apontam para uma Cielo de mentira e encurtam as esperas). */
  static opcoes: { chamada: OpcoesChamada; download: OpcoesDownload; esperarMs: number; maxTentativas: number } = {
    chamada: {},
    download: {},
    esperarMs: 1000,
    maxTentativas: 3,
  };

  /** Token em memória por organização (vale ~10 min; evita pedir um a cada consulta). */
  private static tokens = new Map<string, TokenCielo & { assinatura: string }>();

  // ------------------------------------------------------------- configuração

  private static resumo(c: CieloExtcConexao | null) {
    const faltando: string[] = [];
    if (!c?.merchantCode) faltando.push('Número da Matriz de Extrato');
    if (!c?.clientIdCifrado) faltando.push('Client ID');
    if (!c?.clientSecretCifrado) faltando.push('Client Secret');
    if (!c?.hmacChaveCifrada) faltando.push('Chave HMAC');
    if (!c?.certificadoCifrado) faltando.push('Certificado assinado (.cer)');
    if (!c?.chavePrivadaCifrada) faltando.push('Chave privada (.key)');

    let certificado: { cadastrado: boolean; validoAte: string | null; assunto: string | null; situacao: 'valido' | 'vencendo' | 'vencido' | null; diasParaVencer: number | null } = {
      cadastrado: false,
      validoAte: null,
      assunto: null,
      situacao: null,
      diasParaVencer: null,
    };
    if (c?.certificadoCifrado && c.certificadoValidoAte) {
      const dias = Math.floor((c.certificadoValidoAte.getTime() - Date.now()) / 86_400_000);
      certificado = {
        cadastrado: true,
        validoAte: c.certificadoValidoAte.toISOString(),
        assunto: c.certificadoAssunto,
        situacao: dias < 0 ? 'vencido' : dias <= AVISO_VENCIMENTO_DIAS ? 'vencendo' : 'valido',
        diasParaVencer: dias,
      };
    }
    return {
      configurada: faltando.length === 0,
      faltando,
      ambiente: (c?.ambiente ?? 1) as AmbienteCielo,
      merchantCodeFinal: c?.merchantCode ? c.merchantCode.slice(-4) : null,
      clientIdFinal: c?.clientIdFinal ?? null,
      hmacConfigurada: !!c?.hmacChaveCifrada,
      certificado,
      atualizadoEm: c ? c.atualizadoEm.toISOString() : null,
    };
  }

  static async obterConexao(organizacaoId: string) {
    return this.resumo(await repo().findOne({ where: { organizacaoId } }));
  }

  /** Salva só o que veio (a Cielo entrega as peças em momentos diferentes). Valida o certificado e se a chave combina com ele. */
  static async salvarConexao(organizacaoId: string, dados: DadosConexaoCielo) {
    const conexao = (await repo().findOne({ where: { organizacaoId } })) ?? repo().create({ organizacaoId, ambiente: 1 });
    const vazio = Object.values(dados).every((v) => v === undefined || (typeof v === 'string' && v.trim() === ''));
    if (vazio) throw new AppError('Informe pelo menos um dado da Cielo para salvar.', 422);

    if (dados.merchantCode?.trim()) {
      const codigo = dados.merchantCode.replace(/\D/g, '');
      if (codigo.length < 4 || codigo.length > 20) throw new AppError('O número da Matriz de Extrato deve ter só dígitos (ex.: 10 dígitos).', 422);
      conexao.merchantCode = codigo;
    }
    if (dados.ambiente !== undefined) {
      if (dados.ambiente !== 1 && dados.ambiente !== 2) throw new AppError('Ambiente inválido (1 = produção, 2 = sandbox).', 422);
      conexao.ambiente = dados.ambiente;
    }
    const clientId = dados.clientId?.trim();
    if (clientId) {
      conexao.clientIdCifrado = cifrarSeg(clientId);
      conexao.clientIdFinal = clientId.slice(-4);
    }
    if (dados.clientSecret?.trim()) conexao.clientSecretCifrado = cifrarSeg(dados.clientSecret.trim());
    // A chave HMAC entra exatamente como a Cielo mostra (o algoritmo a usa como texto); só se tiram espaços das pontas.
    if (dados.hmacChave?.trim()) conexao.hmacChaveCifrada = cifrarSeg(dados.hmacChave.trim());

    // Certificado e chave: valida cada um e, havendo os dois (novo + guardado, ou os dois novos), confere o par.
    let cert: CertificadoLido | null = null;
    let chave: { pem: string; chave: crypto.KeyObject } | null = null;
    if (dados.certificado?.trim()) cert = lerCertificadoCielo(dados.certificado);
    if (dados.chavePrivada?.trim()) chave = lerChavePrivadaCielo(dados.chavePrivada);
    try {
      if (cert && !chave && conexao.chavePrivadaCifrada) chave = lerChavePrivadaCielo(decifrarSeg(conexao.chavePrivadaCifrada));
      if (chave && !cert && conexao.certificadoCifrado) cert = lerCertificadoCielo(decifrarSeg(conexao.certificadoCifrado));
    } catch (erro) {
      if (erro instanceof AppError) throw erro;
      throw new AppError('Não foi possível ler o certificado/chave já salvos (a chave de cifra do servidor mudou). Envie os dois de novo.', 422);
    }
    if (cert && chave) conferirPar(cert.x509, chave.chave);
    if (dados.certificado?.trim() && cert) {
      conexao.certificadoCifrado = cifrarSeg(cert.pem);
      conexao.certificadoValidoAte = cert.validoAte;
      conexao.certificadoAssunto = cert.assunto;
    }
    if (dados.chavePrivada?.trim() && chave) conexao.chavePrivadaCifrada = cifrarSeg(chave.pem);

    await repo().save(conexao);
    this.tokens.delete(organizacaoId);
    return this.obterConexao(organizacaoId);
  }

  static async removerConexao(organizacaoId: string) {
    await repo().delete({ organizacaoId });
    this.tokens.delete(organizacaoId);
  }

  /** Decifra tudo que a chamada precisa. Só o servidor chega aqui. */
  private static async material(organizacaoId: string) {
    const c = await repo().findOne({ where: { organizacaoId } });
    const { configurada, faltando } = this.resumo(c);
    if (!c || !configurada) throw new AppError(`Falta configurar a Cielo: ${faltando.join(', ')}.`, 422);
    if (c.certificadoValidoAte && c.certificadoValidoAte.getTime() < Date.now()) throw new AppError('O certificado da Cielo está vencido. Peça um novo à Cielo e cadastre-o.', 422);
    try {
      return {
        ambiente: c.ambiente as AmbienteCielo,
        merchantCode: c.merchantCode!,
        clientId: decifrarSeg(c.clientIdCifrado!),
        clientSecret: decifrarSeg(c.clientSecretCifrado!),
        chaveHmac: decifrarSeg(c.hmacChaveCifrada!),
        mtls: { certPem: decifrarSeg(c.certificadoCifrado!), keyPem: decifrarSeg(c.chavePrivadaCifrada!) } as MaterialMtls,
      };
    } catch {
      throw new AppError('Não foi possível ler os dados da Cielo guardados (a chave de cifra do servidor mudou). Informe-os de novo.', 422);
    }
  }

  // ------------------------------------------------------------------- chamadas

  private static async comTentativas<T>(acao: () => Promise<T>): Promise<T> {
    const { esperarMs, maxTentativas } = this.opcoes;
    let ultimo: ErroCielo | null = null;
    for (let tentativa = 1; tentativa <= maxTentativas; tentativa++) {
      if (tentativa > 1) await dormir(esperarMs * 2 ** (tentativa - 2));
      try {
        return await acao();
      } catch (erro) {
        if (!(erro instanceof ErroCielo) || !erro.transitorio) throw erro;
        ultimo = erro;
      }
    }
    throw ultimo ?? new ErroCielo('Falha ao falar com a Cielo.');
  }

  private static async token(organizacaoId: string, m: Awaited<ReturnType<typeof CieloExtcService.material>>, renovar = false) {
    // A assinatura identifica com QUAIS credenciais o token foi pedido (trocou o secret → pede outro).
    const assinatura = crypto.createHash('sha256').update(`${m.ambiente}|${m.clientId}|${m.clientSecret}`).digest('hex');
    const guardado = this.tokens.get(organizacaoId);
    if (!renovar && guardado && guardado.assinatura === assinatura && guardado.expiraEm - Date.now() > 30_000) return guardado.accessToken;
    const novo = await this.comTentativas(() => obterToken(m.ambiente, { clientId: m.clientId, clientSecret: m.clientSecret }, m.mtls, this.opcoes.chamada));
    this.tokens.set(organizacaoId, { ...novo, assinatura });
    return novo.accessToken;
  }

  private static async links(organizacaoId: string, m: Awaited<ReturnType<typeof CieloExtcService.material>>, de: string, ate: string, tipos: number[], processos: ProcessoCielo[]): Promise<LinkCielo[]> {
    const pedir = async (renovar: boolean) => {
      const token = await this.token(organizacaoId, m, renovar);
      return this.comTentativas(() =>
        gerarLinks(m.ambiente, { merchantCode: m.merchantCode, fileType: tipos, processType: processos, startDate: de, endDate: ate }, { token, chaveHmac: m.chaveHmac }, m.mtls, this.opcoes.chamada),
      );
    };
    try {
      return await pedir(false);
    } catch (erro) {
      // Token vencido entre o cache e o uso: pede um novo uma vez.
      if (erro instanceof ErroCielo && erro.causa === 'credenciais' && erro.status === 401) return pedir(true);
      throw erro;
    }
  }

  /**
   * Confere o acesso em duas etapas: (1) certificado + Client ID/Secret (obtém o token) e (2) chave HMAC (pede os
   * links de ontem). Nunca lança por falha da Cielo: devolve o motivo e qual etapa falhou.
   */
  static async testarConexao(organizacaoId: string) {
    const inicio = Date.now();
    let m: Awaited<ReturnType<typeof CieloExtcService.material>>;
    try {
      m = await this.material(organizacaoId);
    } catch (erro) {
      if (erro instanceof AppError) return { ok: false, mensagem: erro.message, etapas: [], tempoMs: Date.now() - inicio };
      throw erro;
    }
    const etapas: Array<{ nome: string; ok: boolean; mensagem: string }> = [];
    try {
      await this.token(organizacaoId, m, true);
      etapas.push({ nome: 'Certificado e credenciais (token)', ok: true, mensagem: 'A Cielo aceitou o certificado, o Client ID e o Client Secret.' });
    } catch (erro) {
      etapas.push({ nome: 'Certificado e credenciais (token)', ok: false, mensagem: erro instanceof ErroCielo ? erro.message : 'Falha ao pedir o token.' });
      return { ok: false, mensagem: etapas[0].mensagem, etapas, tempoMs: Date.now() - inicio };
    }
    try {
      const ontem = new Date(Date.now() - 27 * 3600_000).toISOString().slice(0, 10); // ontem, no dia de Brasília
      // Até hoje: logo após um cadastro novo (ex.: troca de matriz) a Cielo recusa um período que termine antes dele.
      const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
      // Cartão e Pix: a Cielo recusa o pedido quando ainda não há nenhum arquivo do tipo (matriz recém-cadastrada).
      const links = await this.links(organizacaoId, m, ontem, hoje, [TIPOS_ARQUIVO_CIELO.VENDAS, TIPOS_ARQUIVO_CIELO.PIX], ['D']);
      etapas.push({ nome: 'Chave HMAC (pedido de links)', ok: true, mensagem: links.length ? `A Cielo gerou ${links.length} link(s) de arquivo para ${ontem}.` : `Assinatura aceita. A Cielo não tem arquivo de vendas para ${ontem} (normal se não houve venda ou se o EDI começou hoje).` });
    } catch (erro) {
      etapas.push({ nome: 'Chave HMAC (pedido de links)', ok: false, mensagem: erro instanceof ErroCielo ? erro.message : 'Falha ao pedir os links.' });
      return { ok: false, mensagem: etapas[1].mensagem, etapas, tempoMs: Date.now() - inicio };
    }
    return { ok: true, mensagem: 'Conexão com a Cielo funcionando.', etapas, tempoMs: Date.now() - inicio };
  }

  // ------------------------------------------------------------------ arquivos

  /**
   * Pede os links dos arquivos de `de`..`ate` e baixa tudo NA HORA (os links valem poucos minutos). Devolve o conteúdo
   * cru dos arquivos; a leitura do layout fica para quem chamar. Falha da Cielo vira 424: nunca 401 (a tela trata como sessão
   * expirada) nem 502 (o Cloudflare troca a resposta pela página dele e a mensagem se perde).
   */
  static async baixarArquivos(
    organizacaoId: string,
    de: string,
    ate: string,
    tipos: number[] = [TIPOS_ARQUIVO_CIELO.VENDAS, TIPOS_ARQUIVO_CIELO.PAGAMENTOS, TIPOS_ARQUIVO_CIELO.PIX],
    processos: ProcessoCielo[] = ['D'],
  ): Promise<{ de: string; ate: string; arquivos: ArquivoCielo[] }> {
    if (!DATA_RE.test(de) || !DATA_RE.test(ate) || Number.isNaN(Date.parse(`${de}T12:00:00Z`)) || Number.isNaN(Date.parse(`${ate}T12:00:00Z`))) {
      throw new AppError('Informe as datas no formato aaaa-mm-dd.', 422);
    }
    const dias = Math.round((Date.parse(`${ate}T12:00:00Z`) - Date.parse(`${de}T12:00:00Z`)) / 86_400_000) + 1;
    if (dias < 1) throw new AppError('A data final não pode ser anterior à inicial.', 422);
    if (dias > MAX_DIAS_CIELO) throw new AppError(`Busque no máximo ${MAX_DIAS_CIELO} dias por vez.`, 422);
    const validos = new Set<number>(Object.values(TIPOS_ARQUIVO_CIELO));
    if (!tipos.length || tipos.some((t) => !validos.has(t))) throw new AppError('Tipo de arquivo inválido (3, 4, 9, 15 ou 16).', 422);
    if (!processos.length) throw new AppError('Informe o tipo de processamento (D, R ou M).', 422);

    const m = await this.material(organizacaoId);
    try {
      const links = await this.links(organizacaoId, m, de, ate, tipos, processos);
      const arquivos: ArquivoCielo[] = [];
      for (const link of links) {
        const conteudo = await this.comTentativas(() => baixarArquivo(link.url, this.opcoes.download));
        arquivos.push({ tipo: link.fileType, nomeDoTipo: NOMES_TIPO_ARQUIVO[link.fileType] ?? `Tipo ${link.fileType}`, geradoEm: link.geradoEm, conteudo });
      }
      return { de, ate, arquivos };
    } catch (erro) {
      if (erro instanceof ErroCielo) throw new AppError(erro.message, 424, { causa: erro.causa });
      throw erro;
    }
  }

  /**
   * Arquivos de VENDAS (cartão e Pix) que cobrem as vendas de `de`..`ate`, já em texto, para o conciliador ler.
   * O arquivo de um dia costuma ser gerado no dia seguinte, então pede até 2 dias depois de `ate` (sem passar de hoje);
   * quem chama fica só com as vendas do período. Os REPROCESSADOS (a Cielo os refaz quando muda o cadastro, por exemplo
   * ao trocar a matriz) vêm num arquivo só para o período todo, que a Cielo só devolve se o pedido começar no primeiro
   * dia dele (ou antes) e terminar hoje. Por isso são pedidos de 30 dias antes de `de` até hoje, em janelas contadas de
   * hoje para trás, e vêm primeiro (são os mais novos).
   */
  static async arquivosDeVendas(organizacaoId: string, de: string, ate: string) {
    const meioDia = (data: string) => (DATA_RE.test(data) ? Date.parse(`${data}T12:00:00Z`) : NaN);
    const inicio = meioDia(de);
    const fim = meioDia(ate);
    if (Number.isNaN(inicio) || Number.isNaN(fim)) throw new AppError('Informe as datas no formato aaaa-mm-dd.', 422);
    if (fim < inicio) throw new AppError('A data final não pode ser anterior à inicial.', 422);
    if ((fim - inicio) / 86_400_000 + 1 > MAX_DIAS_VENDAS_CIELO) throw new AppError(`Busque no máximo ${MAX_DIAS_VENDAS_CIELO} dias por vez.`, 422);
    const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10); // o dia de Brasília
    if (de > hoje) throw new AppError('A data inicial ainda não chegou.', 422);
    const comFolga = new Date(fim + 2 * 86_400_000).toISOString().slice(0, 10);
    const tipos = [TIPOS_ARQUIVO_CIELO.VENDAS, TIPOS_ARQUIVO_CIELO.PIX];
    // A primeira falha fica guardada: só aparece se no fim não houver arquivo nenhum.
    let falha: unknown;
    let diarios: ArquivoCielo[] = [];
    try {
      diarios = (await this.baixarArquivos(organizacaoId, de, comFolga < hoje ? comFolga : hoje, tipos, ['D'])).arquivos;
    } catch (erro) {
      // A Cielo recusa o período dos diários quando ele é anterior ao cadastro atual (matriz nova): os dias antigos só
      // existem nos reprocessados. Qualquer outra falha (credencial, conexão...) aparece na hora.
      if (!(erro instanceof AppError && (erro.details as { causa?: string } | undefined)?.causa === 'parametros')) throw erro;
      falha = erro;
    }
    // em janelas, porque cada pedido aceita no máximo MAX_DIAS_CIELO dias
    const reprocessados: ArquivoCielo[] = [];
    const ultimo = meioDia(hoje);
    const iso = (instante: number) => new Date(instante).toISOString().slice(0, 10);
    const primeiro = inicio - (MAX_DIAS_CIELO - 1) * 86_400_000;
    for (let b = ultimo; b >= primeiro; b -= MAX_DIAS_CIELO * 86_400_000) {
      const a = Math.max(b - (MAX_DIAS_CIELO - 1) * 86_400_000, primeiro);
      try {
        reprocessados.push(...(await this.baixarArquivos(organizacaoId, iso(a), iso(b), tipos, ['R'])).arquivos);
      } catch (erro) {
        falha ??= erro;
        logger.warn('Cielo: não foi possível buscar os arquivos reprocessados', { organizacaoId, erro: erro instanceof Error ? erro.message : String(erro) });
      }
    }
    if (falha && !diarios.length && !reprocessados.length) throw falha;
    try {
      const arquivos = [...reprocessados, ...diarios].flatMap((arquivo) =>
        desempacotarArquivoCielo(arquivo.conteudo).map((parte) => ({
          nome: parte.nome || `CIELO${String(arquivo.tipo).padStart(2, '0')} de ${arquivo.geradoEm}`,
          tipo: arquivo.tipo,
          geradoEm: arquivo.geradoEm,
          texto: parte.conteudo.toString('latin1'),
        })),
      );
      return { de, ate, arquivos };
    } catch (erro) {
      if (erro instanceof ErroCielo) throw new AppError(erro.message, 424);
      throw erro;
    }
  }
}
