/**
 * Cliente do Web Service NFeDistribuicaoDFe (Ambiente Nacional da NF-e), método distNSU.
 *
 * Autenticação: certificado digital A1 do destinatário (TLS com certificado de cliente). A consulta em si não
 * leva assinatura XML — só o CNPJ, a UF do autor e o último NSU.
 *
 * Regras da SEFAZ que quem chama precisa respeitar (ver FiscalDistribuicaoService):
 *  - cStat 138: há documentos. Dá para continuar de imediato enquanto ultNSU < maxNSU.
 *  - cStat 137: nenhum documento. Esperar pelo menos 1 hora.
 *  - cStat 656: consumo indevido. Parar e esperar o bloqueio (1 hora).
 */
import https from 'https';
import zlib from 'zlib';
import { XMLParser } from 'fast-xml-parser';
import { AUTORIDADES_SEFAZ } from './cadeiasSefaz';

export type AmbienteFiscal = 1 | 2;

export const URL_DISTRIBUICAO: Record<AmbienteFiscal, string> = {
  1: 'https://www1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
  2: 'https://hom1.nfe.fazenda.gov.br/NFeDistribuicaoDFe/NFeDistribuicaoDFe.asmx',
};

export const NSU_ZERO = '000000000000000';

/** NSU sempre com 15 dígitos (é assim que a SEFAZ envia e espera). */
export function normalizarNsu(valor: string | number | null | undefined): string {
  const digitos = String(valor ?? '').replace(/\D/g, '');
  return (digitos || '0').padStart(15, '0').slice(-15);
}

export class ErroSefaz extends Error {
  constructor(
    mensagem: string,
    /** Vale tentar de novo mais tarde? (rede, timeout, 5xx) */
    public readonly transitorio = false,
    public readonly status?: number,
  ) {
    super(mensagem);
    this.name = 'ErroSefaz';
  }
}

export interface DocumentoZip {
  nsu: string;
  /** Ex.: resNFe_v1.01.xsd, procNFe_v4.00.xsd, resEvento_v1.01.xsd, procEventoNFe_v1.00.xsd */
  schema: string;
  /** O XML já descompactado (UTF-8). */
  xml: string;
}

export interface RetornoDistribuicao {
  cStat: number;
  motivo: string;
  ultNSU: string;
  maxNSU: string;
  documentos: DocumentoZip[];
}

export interface ParametrosDistribuicao {
  ambiente: AmbienteFiscal;
  /** Código IBGE da UF do autor (ex.: 26 = Pernambuco). */
  cUFAutor: number;
  /** CNPJ do destinatário, só dígitos. */
  cnpj: string;
  ultNSU: string;
}

export interface RequisicaoSefaz {
  url: string;
  corpo: string;
  certPem: string;
  keyPem: string;
  timeoutMs: number;
  /** SOAPAction do serviço (padrão: distribuição de DF-e). */
  acao?: string;
}
export type TransporteSefaz = (requisicao: RequisicaoSefaz) => Promise<{ status: number; corpo: string }>;

const escapar = (texto: string) => texto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function montarEnvelopeDistNSU(p: ParametrosDistribuicao): string {
  const cnpj = p.cnpj.replace(/\D/g, '');
  if (cnpj.length !== 14) throw new ErroSefaz('CNPJ inválido para consultar a SEFAZ.');
  return (
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">' +
    '<soap12:Body>' +
    '<nfeDistDFeInteresse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe">' +
    '<nfeDadosMsg>' +
    `<distDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><tpAmb>${p.ambiente}</tpAmb><cUFAutor>${p.cUFAutor}</cUFAutor><CNPJ>${escapar(cnpj)}</CNPJ>` +
    `<distNSU><ultNSU>${normalizarNsu(p.ultNSU)}</ultNSU></distNSU></distDFeInt>` +
    '</nfeDadosMsg>' +
    '</nfeDistDFeInteresse>' +
    '</soap12:Body>' +
    '</soap12:Envelope>'
  );
}

const analisador = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (nome) => nome === 'docZip',
});

/** Procura um elemento pelo nome em qualquer profundidade (o envelope SOAP aninha bastante). */
export function acharElemento(no: unknown, nome: string): unknown {
  if (no === null || typeof no !== 'object') return undefined;
  const objeto = no as Record<string, unknown>;
  if (nome in objeto) return objeto[nome];
  for (const valor of Object.values(objeto)) {
    const achado = acharElemento(valor, nome);
    if (achado !== undefined) return achado;
  }
  return undefined;
}

const texto = (valor: unknown): string => (valor === undefined || valor === null ? '' : typeof valor === 'object' ? String((valor as Record<string, unknown>)['#text'] ?? '') : String(valor)).trim();

/** Lê a resposta SOAP da SEFAZ e já descompacta (base64 + gzip) cada documento. */
export function lerRetornoDistribuicao(soapXml: string): RetornoDistribuicao {
  let arvore: unknown;
  try {
    arvore = analisador.parse(soapXml);
  } catch {
    throw new ErroSefaz('A SEFAZ respondeu algo que não é XML válido.', true);
  }
  const ret = acharElemento(arvore, 'retDistDFeInt') as Record<string, unknown> | undefined;
  if (!ret) {
    const falha = texto(acharElemento(arvore, 'faultstring')) || texto(acharElemento(arvore, 'Text'));
    throw new ErroSefaz(falha ? `A SEFAZ recusou a consulta: ${falha}` : 'Resposta da SEFAZ sem o retorno esperado (retDistDFeInt).', true);
  }
  const cStat = Number(texto(ret.cStat));
  if (!Number.isFinite(cStat)) throw new ErroSefaz('Resposta da SEFAZ sem o código de status (cStat).', true);

  const lote = ret.loteDistDFeInt as Record<string, unknown> | undefined;
  const brutos = ((lote?.docZip as unknown[]) ?? []).filter(Boolean);
  const documentos: DocumentoZip[] = brutos.map((item) => {
    const dado = item as Record<string, unknown>;
    const base64 = texto(item);
    let xml: string;
    try {
      xml = zlib.gunzipSync(Buffer.from(base64, 'base64')).toString('utf8');
    } catch {
      throw new ErroSefaz(`Não consegui descompactar o documento NSU ${String(dado['@_NSU'] ?? '?')} enviado pela SEFAZ.`);
    }
    return { nsu: normalizarNsu(String(dado['@_NSU'] ?? '')), schema: String(dado['@_schema'] ?? ''), xml };
  });

  return { cStat, motivo: texto(ret.xMotivo), ultNSU: normalizarNsu(texto(ret.ultNSU)), maxNSU: normalizarNsu(texto(ret.maxNSU)), documentos };
}

/** Transporte real: HTTPS com certificado de cliente (PEM). */
export const transporteHttps: TransporteSefaz = (requisicao) =>
  new Promise((resolve, reject) => {
    const url = new URL(requisicao.url);
    const corpo = Buffer.from(requisicao.corpo, 'utf8');
    const req = https.request(
      {
        method: 'POST',
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        cert: requisicao.certPem,
        key: requisicao.keyPem,
        // verificação do servidor SEMPRE ligada; só acrescentamos as cadeias que a SEFAZ não envia (ver cadeiasSefaz.ts)
        ca: AUTORIDADES_SEFAZ,
        minVersion: 'TLSv1.2',
        timeout: requisicao.timeoutMs,
        headers: {
          'Content-Type': `application/soap+xml; charset=utf-8; action="${requisicao.acao ?? 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe/nfeDistDFeInteresse'}"`,
          'Content-Length': corpo.length,
        },
      },
      (res) => {
        const partes: Buffer[] = [];
        res.on('data', (parte: Buffer) => partes.push(parte));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, corpo: Buffer.concat(partes).toString('utf8') }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('tempo esgotado')));
    req.on('error', (erro) => reject(erro));
    req.end(corpo);
  });

/** Uma consulta distNSU. Erros de rede viram ErroSefaz transitório; o resultado é interpretado por quem chama. */
export async function consultarDistribuicao(
  parametros: ParametrosDistribuicao,
  material: { certPem: string; keyPem: string },
  opcoes: { transporte?: TransporteSefaz; url?: string; timeoutMs?: number } = {},
): Promise<RetornoDistribuicao> {
  const transporte = opcoes.transporte ?? transporteHttps;
  let resposta: { status: number; corpo: string };
  try {
    resposta = await transporte({
      url: opcoes.url ?? URL_DISTRIBUICAO[parametros.ambiente],
      corpo: montarEnvelopeDistNSU(parametros),
      certPem: material.certPem,
      keyPem: material.keyPem,
      timeoutMs: opcoes.timeoutMs ?? 60_000,
    });
  } catch (erro) {
    const mensagem = erro instanceof Error ? erro.message : 'erro de rede';
    throw new ErroSefaz(`Não foi possível falar com a SEFAZ (${mensagem}).`, true);
  }
  if (resposta.status >= 500) throw new ErroSefaz(`A SEFAZ respondeu erro ${resposta.status}.`, true, resposta.status);
  if (resposta.status === 403 || resposta.status === 401) throw new ErroSefaz(`A SEFAZ recusou o certificado (HTTP ${resposta.status}). Confira se o certificado A1 está válido e é do CNPJ consultado.`, false, resposta.status);
  if (resposta.status >= 400) throw new ErroSefaz(`A SEFAZ respondeu HTTP ${resposta.status}.`, false, resposta.status);
  return lerRetornoDistribuicao(resposta.corpo);
}
