/**
 * Evento de Manifestação do Destinatário (NF-e): montagem do XML, assinatura XML-DSig com o certificado A1 e leitura
 * do retorno do web service NFeRecepcaoEvento4 (Ambiente Nacional, órgão 91).
 *
 * O XML é montado SEM espaços/quebras entre as tags e já na forma canônica (C14N 1.0), de modo que o que se assina é
 * exatamente o que se envia. Nada aqui registra certificado, chave privada ou senha.
 */
import crypto from 'crypto';
import forge from 'node-forge';
import { XMLParser } from 'fast-xml-parser';
import { acharElemento, AmbienteFiscal, ErroSefaz } from './sefaz';

export type TipoManifestacao = 'CIENCIA' | 'CONFIRMACAO' | 'DESCONHECIMENTO' | 'NAO_REALIZADA';

export const DADOS_MANIFESTACAO: Record<TipoManifestacao, { tpEvento: string; descricao: string; rotulo: string }> = {
  CIENCIA: { tpEvento: '210210', descricao: 'Ciencia da Operacao', rotulo: 'Ciência da operação' },
  CONFIRMACAO: { tpEvento: '210200', descricao: 'Confirmacao da Operacao', rotulo: 'Confirmação da operação' },
  DESCONHECIMENTO: { tpEvento: '210220', descricao: 'Desconhecimento da Operacao', rotulo: 'Desconhecimento da operação' },
  NAO_REALIZADA: { tpEvento: '210240', descricao: 'Operacao nao Realizada', rotulo: 'Operação não realizada' },
};

export const URL_RECEPCAO_EVENTO: Record<AmbienteFiscal, string> = {
  1: 'https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx',
  2: 'https://hom.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx',
};
export const ACAO_RECEPCAO_EVENTO = 'http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4/nfeRecepcaoEvento';

/** Um lote aceita até 20 eventos. */
export const MAX_EVENTOS_POR_LOTE = 20;
export const JUSTIFICATIVA_MIN = 15;
export const JUSTIFICATIVA_MAX = 255;

const NS_NFE = 'http://www.portalfiscal.inf.br/nfe';
const NS_DSIG = 'http://www.w3.org/2000/09/xmldsig#';
const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';

/** Escapa como a canonicalização exige para texto (& < > e CR). */
const escapar = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#xD;');

export interface EntradaEvento {
  chave: string;
  tipo: TipoManifestacao;
  cnpj: string;
  ambiente: AmbienteFiscal;
  /** Só a "operação não realizada" leva justificativa (15 a 255 caracteres). */
  justificativa?: string | null;
  sequencia?: number;
  agora?: Date;
}

export function idDoEvento(chave: string, tipo: TipoManifestacao, sequencia = 1) {
  return `ID${DADOS_MANIFESTACAO[tipo].tpEvento}${chave}${String(sequencia).padStart(2, '0')}`;
}

/** Data/hora com o fuso de Recife (−03:00), como a SEFAZ espera em dhEvento. */
export function dhEvento(agora: Date) {
  const local = new Date(agora.getTime() - 3 * 3_600_000).toISOString().slice(0, 19);
  return `${local}-03:00`;
}

export function limparJustificativa(texto: string | null | undefined) {
  return (texto ?? '').replace(/\s+/g, ' ').trim();
}

/** `<infEvento>` na forma canônica; `comNamespace` só para calcular o digest (dentro do envelope o namespace é herdado). */
function infEvento(e: EntradaEvento, comNamespace: boolean) {
  const dados = DADOS_MANIFESTACAO[e.tipo];
  const sequencia = e.sequencia ?? 1;
  const justificativa = limparJustificativa(e.justificativa);
  const xJust = e.tipo === 'NAO_REALIZADA' ? `<xJust>${escapar(justificativa)}</xJust>` : '';
  return (
    `<infEvento${comNamespace ? ` xmlns="${NS_NFE}"` : ''} Id="${idDoEvento(e.chave, e.tipo, sequencia)}">` +
    `<cOrgao>91</cOrgao><tpAmb>${e.ambiente}</tpAmb><CNPJ>${e.cnpj.replace(/\D/g, '')}</CNPJ><chNFe>${e.chave}</chNFe>` +
    `<dhEvento>${dhEvento(e.agora ?? new Date())}</dhEvento><tpEvento>${dados.tpEvento}</tpEvento><nSeqEvento>${sequencia}</nSeqEvento><verEvento>1.00</verEvento>` +
    `<detEvento versao="1.00"><descEvento>${dados.descricao}</descEvento>${xJust}</detEvento>` +
    '</infEvento>'
  );
}

function certificadoBase64(certPem: string) {
  const primeiro = certPem.match(/-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/);
  if (!primeiro) throw new ErroSefaz('Não encontrei o certificado para assinar o evento.');
  return primeiro[1].replace(/\s+/g, '');
}

/** Elemento `<evento>` completo e assinado (RSA-SHA1 + SHA1, os algoritmos exigidos pelo layout 4.00). */
export function montarEventoAssinado(e: EntradaEvento, material: { certPem: string; keyPem: string }): string {
  validarEntrada(e);
  const id = idDoEvento(e.chave, e.tipo, e.sequencia ?? 1);
  const digest = crypto.createHash('sha1').update(infEvento(e, true), 'utf8').digest('base64');
  const signedInfo =
    `<SignedInfo>` +
    `<CanonicalizationMethod Algorithm="${C14N}"></CanonicalizationMethod>` +
    `<SignatureMethod Algorithm="http://www.w3.org/2000/09/xmldsig#rsa-sha1"></SignatureMethod>` +
    `<Reference URI="#${id}"><Transforms>` +
    `<Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></Transform>` +
    `<Transform Algorithm="${C14N}"></Transform></Transforms>` +
    `<DigestMethod Algorithm="http://www.w3.org/2000/09/xmldsig#sha1"></DigestMethod>` +
    `<DigestValue>${digest}</DigestValue></Reference></SignedInfo>`;
  // O que se assina é o SignedInfo canônico: nele o namespace da assinatura aparece declarado.
  const canonico = signedInfo.replace('<SignedInfo>', `<SignedInfo xmlns="${NS_DSIG}">`);
  const chave = forge.pki.privateKeyFromPem(material.keyPem) as forge.pki.rsa.PrivateKey;
  const md = forge.md.sha1.create();
  md.update(forge.util.encodeUtf8(canonico));
  const assinatura = forge.util.encode64(chave.sign(md));
  return (
    `<evento versao="1.00">${infEvento(e, false)}` +
    `<Signature xmlns="${NS_DSIG}">${signedInfo}<SignatureValue>${assinatura}</SignatureValue>` +
    `<KeyInfo><X509Data><X509Certificate>${certificadoBase64(material.certPem)}</X509Certificate></X509Data></KeyInfo></Signature></evento>`
  );
}

function validarEntrada(e: EntradaEvento) {
  if (!/^\d{44}$/.test(e.chave)) throw new ErroSefaz('Chave de acesso inválida.');
  if (e.cnpj.replace(/\D/g, '').length !== 14) throw new ErroSefaz('CNPJ inválido para manifestar.');
  if (e.tipo === 'NAO_REALIZADA') {
    const n = limparJustificativa(e.justificativa).length;
    if (n < JUSTIFICATIVA_MIN || n > JUSTIFICATIVA_MAX) throw new ErroSefaz(`A justificativa precisa ter de ${JUSTIFICATIVA_MIN} a ${JUSTIFICATIVA_MAX} caracteres.`);
  }
}

/** Envelope SOAP 1.2 com o lote (`envEvento`). Devolve também cada evento assinado, para guardar o que foi enviado. */
export function montarEnvelopeEventos(eventos: EntradaEvento[], material: { certPem: string; keyPem: string }, idLote: string | number): { corpo: string; eventosXml: string[] } {
  if (eventos.length === 0 || eventos.length > MAX_EVENTOS_POR_LOTE) throw new ErroSefaz(`Um lote leva de 1 a ${MAX_EVENTOS_POR_LOTE} eventos.`);
  const eventosXml = eventos.map((e) => montarEventoAssinado(e, material));
  const lote = `<envEvento xmlns="${NS_NFE}" versao="1.00"><idLote>${String(idLote).replace(/\D/g, '').slice(0, 15) || '1'}</idLote>${eventosXml.join('')}</envEvento>`;
  const corpo =
    '<?xml version="1.0" encoding="utf-8"?>' +
    '<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">' +
    '<soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4">' +
    lote +
    '</nfeDadosMsg></soap12:Body></soap12:Envelope>';
  return { corpo, eventosXml };
}

// ------------------------------------------------------------------ retorno

export interface RetornoEvento {
  chave: string;
  tpEvento: string;
  sequencia: number;
  cStat: number;
  motivo: string;
  protocolo: string | null;
}
export interface RetornoLoteEventos {
  cStat: number;
  motivo: string;
  eventos: RetornoEvento[];
}

const analisador = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false, trimValues: true, isArray: (nome) => nome === 'retEvento' });
const texto = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'object' ? String((v as Record<string, unknown>)['#text'] ?? '') : String(v)).trim();

export function lerRetornoEventos(soapXml: string): RetornoLoteEventos {
  let arvore: unknown;
  try {
    arvore = analisador.parse(soapXml);
  } catch {
    throw new ErroSefaz('A SEFAZ respondeu algo que não é XML válido.', true);
  }
  const ret = acharElemento(arvore, 'retEnvEvento') as Record<string, unknown> | undefined;
  if (!ret) {
    const falha = texto(acharElemento(arvore, 'faultstring')) || texto(acharElemento(arvore, 'Text'));
    throw new ErroSefaz(falha ? `A SEFAZ recusou o evento: ${falha}` : 'Resposta da SEFAZ sem o retorno esperado (retEnvEvento).', true);
  }
  const eventos = ((ret.retEvento as Array<Record<string, unknown>> | undefined) ?? []).map((r) => {
    const inf = (r.infEvento ?? {}) as Record<string, unknown>;
    return {
      chave: texto(inf.chNFe),
      tpEvento: texto(inf.tpEvento),
      sequencia: Number(texto(inf.nSeqEvento)) || 1,
      cStat: Number(texto(inf.cStat)),
      motivo: texto(inf.xMotivo),
      protocolo: texto(inf.nProt) || null,
    };
  });
  return { cStat: Number(texto(ret.cStat)), motivo: texto(ret.xMotivo), eventos };
}

/** 135 = registrado e vinculado à NF-e; 136 = registrado, mas não vinculado (a NF-e ainda não chegou ao Ambiente Nacional). */
export const CSTAT_EVENTO_REGISTRADO = [135, 136];
/** 573 = rejeição por duplicidade: esse evento já foi registrado antes. */
export const CSTAT_EVENTO_DUPLICADO = 573;
