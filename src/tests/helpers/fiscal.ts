import forge from 'node-forge';
import zlib from 'zlib';
import { MensagemFiscal } from '../../services/FiscalEmailService';
import { RequisicaoSefaz, TransporteSefaz } from '../../utils/fiscal/sefaz';

/** Tudo aqui é INVENTADO: certificado autoassinado gerado na hora, notas e CNPJs fictícios. Nada vai à SEFAZ real. */

export const CNPJ_LOJA = '45595257000171';
export const CNPJ_FORNECEDOR = '11222333000181';

export function gerarPfx(opcoes: { cnpj?: string | null; senha?: string; validoDe?: Date; validoAte?: Date; nome?: string } = {}): { base64: string; senha: string } {
  const senha = opcoes.senha ?? 'senha-de-teste';
  const chaves = forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 });
  const cert = forge.pki.createCertificate();
  cert.publicKey = chaves.publicKey;
  cert.serialNumber = '01' + Math.floor(Math.random() * 1e8).toString(16);
  cert.validity.notBefore = opcoes.validoDe ?? new Date(Date.now() - 30 * 86_400_000);
  cert.validity.notAfter = opcoes.validoAte ?? new Date(Date.now() + 300 * 86_400_000);
  const cnpj = opcoes.cnpj === undefined ? CNPJ_LOJA : opcoes.cnpj;
  const cn = `${opcoes.nome ?? 'DROGARIA TESTE LTDA'}${cnpj ? `:${cnpj}` : ''}`;
  const atributos = [{ name: 'commonName', value: cn }, { name: 'countryName', value: 'BR' }];
  cert.setSubject(atributos);
  cert.setIssuer(atributos);
  cert.sign(chaves.privateKey, forge.md.sha256.create());
  const p12 = forge.pkcs12.toPkcs12Asn1(chaves.privateKey, [cert], senha, { algorithm: '3des' });
  return { base64: Buffer.from(forge.asn1.toDer(p12).getBytes(), 'binary').toString('base64'), senha };
}

/** Chave de 44 dígitos fictícia: UF 26, AAMM, CNPJ, modelo 55, série, número... */
export function chaveNfe(numero: number, cnpjEmitente = CNPJ_FORNECEDOR, aamm = '2612') {
  return `26${aamm}${cnpjEmitente}55001${String(numero).padStart(9, '0')}1${String(numero).padStart(8, '0')}0`.slice(0, 44).padEnd(44, '0');
}

export function xmlResNFe(chave: string, extra: { valor?: string; situacao?: number; nome?: string } = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?><resNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><chNFe>${chave}</chNFe><CNPJ>${chave.slice(6, 20)}</CNPJ><xNome>${extra.nome ?? 'DISTRIBUIDORA FICTICIA LTDA'}</xNome><IE>1234567</IE><dhEmi>2026-12-05T10:30:00-03:00</dhEmi><tpNF>1</tpNF><vNF>${extra.valor ?? '1234.56'}</vNF><digVal>abc=</digVal><dhRecbto>2026-12-05T10:31:10-03:00</dhRecbto><nProt>126000000000001</nProt><cSitNFe>${extra.situacao ?? 1}</cSitNFe></resNFe>`;
}

export function xmlProcNFe(chave: string, extra: { valor?: string; itens?: number; preenchimento?: number } = {}) {
  const itens = Array.from({ length: extra.itens ?? 2 }, (_, i) => `<det nItem="${i + 1}"><prod><cProd>P${i + 1}</cProd><xProd>PRODUTO FICTICIO ${i + 1}</xProd><NCM>30049099</NCM><CFOP>5102</CFOP><uCom>CX</uCom><qCom>${i + 2}.0000</qCom><vUnCom>10.5000000000</vUnCom><vProd>${((i + 2) * 10.5).toFixed(2)}</vProd></prod></det>`).join('');
  const enchimento = extra.preenchimento ? `<!--${'x'.repeat(extra.preenchimento)}-->` : '';
  return `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="http://www.portalfiscal.inf.br/nfe" versao="4.00"><NFe xmlns="http://www.portalfiscal.inf.br/nfe"><infNFe Id="NFe${chave}" versao="4.00"><ide><nNF>${Number(chave.slice(25, 34))}</nNF><serie>1</serie><dhEmi>2026-12-05T10:30:00-03:00</dhEmi></ide><emit><CNPJ>${chave.slice(6, 20)}</CNPJ><xNome>DISTRIBUIDORA FICTICIA LTDA</xNome></emit><dest><CNPJ>${CNPJ_LOJA}</CNPJ><xNome>DROGARIA TESTE LTDA</xNome></dest>${itens}<total><ICMSTot><vNF>${extra.valor ?? '1234.56'}</vNF></ICMSTot></total></infNFe></NFe><protNFe versao="4.00"><infProt><chNFe>${chave}</chNFe><dhRecbto>2026-12-05T10:31:10-03:00</dhRecbto><nProt>126000000000001</nProt><cStat>100</cStat></infProt></protNFe>${enchimento}</nfeProc>`;
}

export function xmlResEvento(chave: string, tipo = '110111', seq = 1) {
  return `<?xml version="1.0" encoding="UTF-8"?><resEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><cOrgao>91</cOrgao><CNPJ>${chave.slice(6, 20)}</CNPJ><chNFe>${chave}</chNFe><dhEvento>2026-12-06T09:00:00-03:00</dhEvento><tpEvento>${tipo}</tpEvento><nSeqEvento>${seq}</nSeqEvento><xEvento>Cancelamento homologado</xEvento><dhRecbto>2026-12-06T09:00:05-03:00</dhRecbto><nProt>226000000000001</nProt></resEvento>`;
}

export function xmlProcEvento(chave: string, tipo = '110111', seq = 1) {
  return `<?xml version="1.0" encoding="UTF-8"?><procEventoNFe xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00"><evento versao="1.00"><infEvento Id="ID${tipo}${chave}01"><cOrgao>26</cOrgao><tpAmb>1</tpAmb><CNPJ>${chave.slice(6, 20)}</CNPJ><chNFe>${chave}</chNFe><dhEvento>2026-12-06T09:00:00-03:00</dhEvento><tpEvento>${tipo}</tpEvento><nSeqEvento>${seq}</nSeqEvento><detEvento versao="1.00"><descEvento>Cancelamento</descEvento></detEvento></infEvento></evento><retEvento versao="1.00"><infEvento><cStat>135</cStat><xEvento>Evento registrado</xEvento><nProt>226000000000001</nProt></infEvento></retEvento></procEventoNFe>`;
}

export interface DocFalso {
  nsu: number;
  schema: string;
  xml: string;
}
export const docResNFe = (nsu: number, chave: string, extra?: Parameters<typeof xmlResNFe>[1]): DocFalso => ({ nsu, schema: 'resNFe_v1.01.xsd', xml: xmlResNFe(chave, extra) });
export const docProcNFe = (nsu: number, chave: string, extra?: Parameters<typeof xmlProcNFe>[1]): DocFalso => ({ nsu, schema: 'procNFe_v4.00.xsd', xml: xmlProcNFe(chave, extra) });
export const docResEvento = (nsu: number, chave: string, tipo = '110111', seq = 1): DocFalso => ({ nsu, schema: 'resEvento_v1.01.xsd', xml: xmlResEvento(chave, tipo, seq) });
export const docProcEvento = (nsu: number, chave: string, tipo = '110111', seq = 1): DocFalso => ({ nsu, schema: 'procEventoNFe_v1.00.xsd', xml: xmlProcEvento(chave, tipo, seq) });

const n15 = (n: number) => String(n).padStart(15, '0');

/** Resposta SOAP idêntica em forma à da SEFAZ (docZip = base64 de gzip). */
export function respostaSoap(cStat: number, motivo: string, ultNSU: number, maxNSU: number, docs: DocFalso[] = []) {
  const lote = docs.length
    ? `<loteDistDFeInt>${docs.map((d) => `<docZip NSU="${n15(d.nsu)}" schema="${d.schema}">${zlib.gzipSync(Buffer.from(d.xml, 'utf8')).toString('base64')}</docZip>`).join('')}</loteDistDFeInt>`
    : '';
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeDistDFeInteresseResponse xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeDistribuicaoDFe"><nfeDistDFeInteresseResult><retDistDFeInt xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.01"><tpAmb>2</tpAmb><verAplic>1.0</verAplic><cStat>${cStat}</cStat><xMotivo>${motivo}</xMotivo><dhResp>2026-12-07T10:00:00-03:00</dhResp><ultNSU>${n15(ultNSU)}</ultNSU><maxNSU>${n15(maxNSU)}</maxNSU>${lote}</retDistDFeInt></nfeDistDFeInteresseResult></nfeDistDFeInteresseResponse></soap:Body></soap:Envelope>`;
}

/** SEFAZ de mentira: devolve as respostas da fila, na ordem, e guarda o que foi pedido. Nunca abre rede. */
export function sefazFalsa(respostas: Array<string | Error | { status: number; corpo: string }> = []) {
  const pedidos: RequisicaoSefaz[] = [];
  const fila = [...respostas];
  const transporte: TransporteSefaz = async (req) => {
    pedidos.push(req);
    const proxima = fila.shift();
    if (proxima === undefined) throw new Error('SEFAZ falsa sem resposta na fila (a consulta não deveria ter acontecido).');
    if (proxima instanceof Error) throw proxima;
    if (typeof proxima === 'string') return { status: 200, corpo: proxima };
    return proxima;
  };
  const ultNsuPedido = (i: number) => pedidos[i].corpo.match(/<ultNSU>(\d+)<\/ultNSU>/)?.[1];
  return { transporte, pedidos, fila, ultNsuPedido };
}

export function enviadorFalso(falhas: Array<Error | null> = []) {
  const enviados: MensagemFiscal[] = [];
  const tentativas: MensagemFiscal[] = [];
  const enviador = async (mensagem: MensagemFiscal) => {
    tentativas.push(mensagem);
    const falha = falhas.shift();
    if (falha) throw falha;
    enviados.push(mensagem);
  };
  return { enviador, enviados, tentativas };
}

/** Resposta do NFeRecepcaoEvento4: lote (128) + um retEvento por evento. */
export function respostaEventos(cStatLote: number, motivoLote: string, eventos: Array<{ chave: string; tpEvento: string; cStat: number; motivo: string; protocolo?: string }> = []) {
  const itens = eventos
    .map(
      (e) =>
        `<retEvento versao="1.00"><infEvento><tpAmb>2</tpAmb><verAplic>1.0</verAplic><cOrgao>91</cOrgao><cStat>${e.cStat}</cStat><xMotivo>${e.motivo}</xMotivo><chNFe>${e.chave}</chNFe><tpEvento>${e.tpEvento}</tpEvento><xEvento>Evento</xEvento><nSeqEvento>1</nSeqEvento><dhRegEvento>2026-12-08T10:00:00-03:00</dhRegEvento>${e.protocolo ? `<nProt>${e.protocolo}</nProt>` : ''}</infEvento></retEvento>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Body><nfeResultMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/NFeRecepcaoEvento4"><retEnvEvento xmlns="http://www.portalfiscal.inf.br/nfe" versao="1.00"><idLote>1</idLote><tpAmb>2</tpAmb><verAplic>1.0</verAplic><cOrgao>91</cOrgao><cStat>${cStatLote}</cStat><xMotivo>${motivoLote}</xMotivo>${itens}</retEnvEvento></nfeResultMsg></soap:Body></soap:Envelope>`;
}
