/**
 * Interpretação dos documentos que a SEFAZ entrega na distribuição: resumo de NF-e, NF-e completa (nfeProc),
 * evento resumido e evento completo. Só leitura de XML — nada aqui toca banco ou rede.
 */
import { XMLParser } from 'fast-xml-parser';
import { acharElemento, DocumentoZip } from './sefaz';

export type SituacaoFiscal = 'AUTORIZADA' | 'CANCELADA' | 'DENEGADA';

/** Tipos de evento que importam: cancelamentos e as manifestações do destinatário. */
export const EVENTOS_CANCELAMENTO = ['110111', '110112'];
export const EVENTOS_MANIFESTACAO: Record<string, 'CIENCIA' | 'CONFIRMACAO' | 'DESCONHECIMENTO' | 'NAO_REALIZADA'> = {
  '210200': 'CONFIRMACAO',
  '210210': 'CIENCIA',
  '210220': 'DESCONHECIMENTO',
  '210240': 'NAO_REALIZADA',
};

export interface ItemNfe {
  codigo: string;
  descricao: string;
  ncm: string | null;
  cfop: string | null;
  unidade: string | null;
  quantidade: number;
  valorUnitario: number;
  valorTotal: number;
}

interface Base {
  nsu: string;
  chave: string;
}

export interface ResumoNfe extends Base {
  tipo: 'RESUMO_NFE';
  emitenteCnpj: string | null;
  emitenteNome: string | null;
  dataEmissao: Date | null;
  valorTotal: number | null;
  situacao: SituacaoFiscal;
  protocolo: string | null;
  dataAutorizacao: Date | null;
}

export interface NfeCompleta extends Base {
  tipo: 'NFE_COMPLETA';
  emitenteCnpj: string | null;
  emitenteNome: string | null;
  destinatarioCnpj: string | null;
  destinatarioNome: string | null;
  numero: string | null;
  serie: string | null;
  dataEmissao: Date | null;
  dataAutorizacao: Date | null;
  valorTotal: number | null;
  situacao: SituacaoFiscal;
  protocolo: string | null;
  itens: ItemNfe[];
  /** O XML original (nfeProc), exatamente como veio. */
  xml: string;
}

export interface EventoNfe extends Base {
  tipo: 'EVENTO';
  tipoEvento: string;
  descricao: string;
  sequencia: number;
  protocolo: string | null;
  dataEvento: Date | null;
  /** true = só o resumo do evento (resEvento); false = o evento completo (procEventoNFe). */
  resumido: boolean;
  xml: string;
}

export interface DocumentoDesconhecido extends Base {
  tipo: 'DESCONHECIDO';
  schema: string;
}

export type DocumentoInterpretado = ResumoNfe | NfeCompleta | EventoNfe | DocumentoDesconhecido;

const analisador = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (nome) => nome === 'det',
});

const t = (valor: unknown): string => (valor === undefined || valor === null ? '' : typeof valor === 'object' ? String((valor as Record<string, unknown>)['#text'] ?? '') : String(valor)).trim();
const vazioParaNulo = (valor: unknown) => t(valor) || null;
const numero = (valor: unknown): number | null => {
  const texto = t(valor);
  if (!texto) return null;
  const n = Number(texto);
  return Number.isFinite(n) ? n : null;
};
const data = (valor: unknown): Date | null => {
  const texto = t(valor);
  if (!texto) return null;
  const ms = Date.parse(texto);
  return Number.isNaN(ms) ? null : new Date(ms);
};
const digitos = (valor: unknown) => t(valor).replace(/\D/g, '');
const so44 = (valor: unknown) => {
  const d = digitos(valor);
  return d.length === 44 ? d : '';
};

/** cSitNFe do resumo: 1 autorizada, 2 denegada, 3 cancelada. cStat do protocolo: 100 autorizada, 110/301/302 denegada. */
function situacaoDoResumo(cSit: string): SituacaoFiscal {
  if (cSit === '3') return 'CANCELADA';
  if (cSit === '2') return 'DENEGADA';
  return 'AUTORIZADA';
}
function situacaoDoProtocolo(cStat: string): SituacaoFiscal {
  if (['110', '301', '302'].includes(cStat)) return 'DENEGADA';
  if (['101', '151', '135', '155'].includes(cStat)) return 'CANCELADA';
  return 'AUTORIZADA';
}

export function interpretarDocumento(doc: DocumentoZip): DocumentoInterpretado {
  let arvore: unknown;
  try {
    arvore = analisador.parse(doc.xml);
  } catch {
    return { tipo: 'DESCONHECIDO', nsu: doc.nsu, chave: '', schema: doc.schema };
  }
  const schema = doc.schema.toLowerCase();

  // ---- resumo de NF-e
  const resNFe = acharElemento(arvore, 'resNFe') as Record<string, unknown> | undefined;
  if (resNFe && (schema.startsWith('resnfe') || !acharElemento(arvore, 'nfeProc'))) {
    const chave = so44(resNFe.chNFe);
    if (!chave) return { tipo: 'DESCONHECIDO', nsu: doc.nsu, chave: '', schema: doc.schema };
    return {
      tipo: 'RESUMO_NFE',
      nsu: doc.nsu,
      chave,
      emitenteCnpj: vazioParaNulo(digitos(resNFe.CNPJ) || digitos(resNFe.CPF)),
      emitenteNome: vazioParaNulo(resNFe.xNome),
      dataEmissao: data(resNFe.dhEmi),
      valorTotal: numero(resNFe.vNF),
      situacao: situacaoDoResumo(t(resNFe.cSitNFe)),
      protocolo: vazioParaNulo(resNFe.nProt),
      dataAutorizacao: data(resNFe.dhRecbto),
    };
  }

  // ---- NF-e completa
  const nfeProc = acharElemento(arvore, 'nfeProc') as Record<string, unknown> | undefined;
  const nfe = (nfeProc?.NFe ?? acharElemento(arvore, 'NFe')) as Record<string, unknown> | undefined;
  const infNFe = nfe?.infNFe as Record<string, unknown> | undefined;
  if (infNFe) {
    const infProt = ((nfeProc?.protNFe as Record<string, unknown> | undefined)?.infProt ?? undefined) as Record<string, unknown> | undefined;
    const chave = so44(infProt?.chNFe) || so44(String(infNFe['@_Id'] ?? '').replace(/^NFe/i, ''));
    if (!chave) return { tipo: 'DESCONHECIDO', nsu: doc.nsu, chave: '', schema: doc.schema };
    const ide = (infNFe.ide ?? {}) as Record<string, unknown>;
    const emit = (infNFe.emit ?? {}) as Record<string, unknown>;
    const dest = (infNFe.dest ?? {}) as Record<string, unknown>;
    const totais = ((infNFe.total as Record<string, unknown> | undefined)?.ICMSTot ?? {}) as Record<string, unknown>;
    const dets = (infNFe.det as Array<Record<string, unknown>> | undefined) ?? [];
    return {
      tipo: 'NFE_COMPLETA',
      nsu: doc.nsu,
      chave,
      emitenteCnpj: vazioParaNulo(digitos(emit.CNPJ) || digitos(emit.CPF)),
      emitenteNome: vazioParaNulo(emit.xNome),
      destinatarioCnpj: vazioParaNulo(digitos(dest.CNPJ) || digitos(dest.CPF)),
      destinatarioNome: vazioParaNulo(dest.xNome),
      numero: vazioParaNulo(ide.nNF),
      serie: vazioParaNulo(ide.serie),
      dataEmissao: data(ide.dhEmi) ?? data(ide.dEmi),
      dataAutorizacao: data(infProt?.dhRecbto),
      valorTotal: numero(totais.vNF),
      situacao: situacaoDoProtocolo(t(infProt?.cStat)),
      protocolo: vazioParaNulo(infProt?.nProt),
      itens: dets.map((det) => {
        const prod = (det.prod ?? {}) as Record<string, unknown>;
        return {
          codigo: t(prod.cProd),
          descricao: t(prod.xProd),
          ncm: vazioParaNulo(prod.NCM),
          cfop: vazioParaNulo(prod.CFOP),
          unidade: vazioParaNulo(prod.uCom),
          quantidade: numero(prod.qCom) ?? 0,
          valorUnitario: numero(prod.vUnCom) ?? 0,
          valorTotal: numero(prod.vProd) ?? 0,
        };
      }),
      xml: doc.xml,
    };
  }

  // ---- evento completo (procEventoNFe) ou resumido (resEvento)
  const procEvento = acharElemento(arvore, 'procEventoNFe') as Record<string, unknown> | undefined;
  const infEvento = ((procEvento?.evento as Record<string, unknown> | undefined)?.infEvento ?? undefined) as Record<string, unknown> | undefined;
  if (procEvento && infEvento) {
    const retInf = ((procEvento.retEvento as Record<string, unknown> | undefined)?.infEvento ?? {}) as Record<string, unknown>;
    const chave = so44(infEvento.chNFe);
    if (!chave) return { tipo: 'DESCONHECIDO', nsu: doc.nsu, chave: '', schema: doc.schema };
    const det = (infEvento.detEvento ?? {}) as Record<string, unknown>;
    return {
      tipo: 'EVENTO',
      nsu: doc.nsu,
      chave,
      tipoEvento: digitos(infEvento.tpEvento),
      descricao: t(det.descEvento) || t(retInf.xEvento),
      sequencia: Number(t(infEvento.nSeqEvento)) || 1,
      protocolo: vazioParaNulo(retInf.nProt),
      dataEvento: data(infEvento.dhEvento),
      resumido: false,
      xml: doc.xml,
    };
  }
  const resEvento = acharElemento(arvore, 'resEvento') as Record<string, unknown> | undefined;
  if (resEvento) {
    const chave = so44(resEvento.chNFe);
    if (!chave) return { tipo: 'DESCONHECIDO', nsu: doc.nsu, chave: '', schema: doc.schema };
    return {
      tipo: 'EVENTO',
      nsu: doc.nsu,
      chave,
      tipoEvento: digitos(resEvento.tpEvento),
      descricao: t(resEvento.xEvento),
      sequencia: Number(t(resEvento.nSeqEvento)) || 1,
      protocolo: vazioParaNulo(resEvento.nProt),
      dataEvento: data(resEvento.dhEvento),
      resumido: true,
      xml: doc.xml,
    };
  }

  return { tipo: 'DESCONHECIDO', nsu: doc.nsu, chave: '', schema: doc.schema };
}

/** 14 dígitos → 00.000.000/0000-00 (para tela e e-mail). */
export function formatarCnpj(valor: string | null | undefined): string {
  const d = (valor ?? '').replace(/\D/g, '');
  return d.length === 14 ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5') : (valor ?? '');
}
