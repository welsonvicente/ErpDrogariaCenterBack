import crypto from 'crypto';
import forge from 'node-forge';
import request from 'supertest';
import { createApp } from '../app';
import { AppDataSource } from '../config/data-source';
import { FiscalConfiguracao, FiscalManifestacao, FiscalNota } from '../models/Fiscal';
import { PerfilUsuario } from '../models/Usuario';
import { FiscalDistribuicaoService } from '../services/FiscalDistribuicaoService';
import { FiscalManifestacaoService } from '../services/FiscalManifestacaoService';
import { resetDb } from '../tests/helpers/db';
import { criarAdmin, criarOrganizacao, gerarToken } from '../tests/helpers/factory';
import { chaveNfe, CNPJ_LOJA, docProcEvento, docResNFe, gerarPfx, respostaEventos, respostaSoap, sefazFalsa } from '../tests/helpers/fiscal';
import { manifestarNotaSchema } from '../dtos/fiscal.dto';
import { idDoEvento, montarEventoAssinado } from '../utils/fiscal/evento';

const T0 = new Date('2026-12-08T13:00:00Z');
const MIN = 60_000;
const depois = (m: number) => new Date(T0.getTime() + m * MIN);

describe('Monitor Fiscal — manifestação do destinatário', () => {
  const app = createApp();
  let pfx: ReturnType<typeof gerarPfx>;

  beforeAll(() => {
    pfx = gerarPfx();
  });
  beforeEach(async () => {
    await resetDb();
    FiscalDistribuicaoService.transporte = undefined;
    FiscalManifestacaoService.transporte = undefined;
  });
  afterAll(() => {
    FiscalDistribuicaoService.transporte = undefined;
    FiscalManifestacaoService.transporte = undefined;
  });

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  async function pronto(extra: Record<string, unknown> = {}) {
    const org = await criarOrganizacao();
    const admin = await criarAdmin(org.id);
    const gerente = await criarAdmin(org.id, { perfil: PerfilUsuario.GERENTE });
    const tokenAdmin = gerarToken(admin);
    expect((await request(app).put('/api/fiscal/certificado').set(auth(tokenAdmin)).send({ arquivoBase64: pfx.base64, senha: pfx.senha })).status).toBe(200);
    const atual = (await request(app).get('/api/fiscal/configuracao').set(auth(tokenAdmin))).body;
    const res = await request(app).put('/api/fiscal/configuracao').set(auth(tokenAdmin)).send({ ...atual, consultaAtiva: true, emailsDestino: ['compras@drogariacenter.com.br'], ...extra });
    expect(res.status).toBe(200);
    return { org, tokenAdmin, tokenGerente: gerarToken(gerente) };
  }
  /** Cria N notas só em resumo (como chegam da SEFAZ antes da ciência). */
  async function notasEmResumo(orgId: string, quantidade: number, inicio = 1) {
    const chaves = Array.from({ length: quantidade }, (_, i) => chaveNfe(inicio + i));
    FiscalDistribuicaoService.transporte = sefazFalsa([respostaSoap(138, 'ok', quantidade, quantidade, chaves.map((c, i) => docResNFe(i + 1, c)))]).transporte;
    await FiscalDistribuicaoService.executar(orgId, 'MANUAL', T0);
    FiscalDistribuicaoService.transporte = undefined;
    return chaves;
  }
  const nota = (chave: string) => AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: { chave } });
  const historico = (chave: string) => AppDataSource.getRepository(FiscalManifestacao).find({ where: { chave }, order: { enviadoEm: 'ASC' } });
  const manifestar = (token: string, id: string, corpo: Record<string, unknown>) => request(app).post(`/api/fiscal/notas/${id}/manifestacoes`).set(auth(token)).send(corpo);
  const registrada = (chave: string, tpEvento: string, protocolo = '891260000000001') => respostaEventos(128, 'Lote de evento processado', [{ chave, tpEvento, cStat: 135, motivo: 'Evento registrado e vinculado a NF-e', protocolo }]);

  describe('o evento assinado', () => {
    it('Id, namespaces e assinatura RSA-SHA1 conferem com o certificado', () => {
      const chave = chaveNfe(1);
      const lido = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.createBuffer(Buffer.from(pfx.base64, 'base64').toString('binary'))), false, pfx.senha);
      const bag = lido.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]![0];
      const cert = lido.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag]![0].cert!;
      const keyPem = forge.pki.privateKeyToPem(bag.key!);
      const certPem = forge.pki.certificateToPem(cert);

      const xml = montarEventoAssinado({ chave, tipo: 'NAO_REALIZADA', cnpj: CNPJ_LOJA, ambiente: 2, justificativa: 'Mercadoria <não> recebida & recusada', agora: T0 }, { certPem, keyPem });
      const id = idDoEvento(chave, 'NAO_REALIZADA');
      expect(id).toBe(`ID210240${chave}01`);
      expect(xml).toContain(`<infEvento Id="${id}">`);
      expect(xml).toContain('<dhEvento>2026-12-08T10:00:00-03:00</dhEvento>');
      expect(xml).toContain('<descEvento>Operacao nao Realizada</descEvento><xJust>Mercadoria &lt;não&gt; recebida &amp; recusada</xJust>');
      expect(xml).toContain(`<Reference URI="#${id}">`);

      // digest do infEvento canônico (com o namespace herdado) e assinatura do SignedInfo canônico
      const inf = xml.match(/<infEvento Id=[\s\S]*?<\/infEvento>/)![0].replace('<infEvento ', '<infEvento xmlns="http://www.portalfiscal.inf.br/nfe" ');
      expect(xml).toContain(`<DigestValue>${crypto.createHash('sha1').update(inf, 'utf8').digest('base64')}</DigestValue>`);
      const signedInfo = xml.match(/<SignedInfo>[\s\S]*?<\/SignedInfo>/)![0].replace('<SignedInfo>', '<SignedInfo xmlns="http://www.w3.org/2000/09/xmldsig#">');
      const valor = xml.match(/<SignatureValue>([\s\S]*?)<\/SignatureValue>/)![1];
      const verificador = crypto.createVerify('RSA-SHA1');
      verificador.update(signedInfo, 'utf8');
      expect(verificador.verify(crypto.createPublicKey(forge.pki.publicKeyToPem(cert.publicKey)), valor, 'base64')).toBe(true);
      expect(xml).toContain(`<X509Certificate>${certPem.replace(/-----[A-Z ]+-----|\s+/g, '')}</X509Certificate>`);
    });

    it('recusa justificativa curta e chave inválida antes de montar', () => {
      const material = { certPem: '', keyPem: '' };
      expect(() => montarEventoAssinado({ chave: chaveNfe(1), tipo: 'NAO_REALIZADA', cnpj: CNPJ_LOJA, ambiente: 2, justificativa: 'curta' }, material)).toThrow(/justificativa/);
      expect(() => montarEventoAssinado({ chave: '123', tipo: 'CIENCIA', cnpj: CNPJ_LOJA, ambiente: 2 }, material)).toThrow(/Chave/);
    });
  });

  it('o tamanho da justificativa é contado em caracteres reais (sequência de "s" e espaços repetidos)', () => {
    expect(manifestarNotaSchema.safeParse({ tipo: 'NAO_REALIZADA', justificativa: 's'.repeat(15) }).success).toBe(true);
    expect(manifestarNotaSchema.safeParse({ tipo: 'NAO_REALIZADA', justificativa: `a${' '.repeat(30)}b` }).success).toBe(false); // espaços repetidos contam como um só
    expect(manifestarNotaSchema.safeParse({ tipo: 'CIENCIA' }).success).toBe(true);
  });

  describe('manifestação manual', () => {
    it('ciência: envia o evento 210210 ao ambiente de homologação, registra protocolo e histórico e a nota passa a CIENCIA', async () => {
      const { org, tokenGerente } = await pronto();
      const [chave] = await notasEmResumo(org.id, 1);
      const sefaz = sefazFalsa([registrada(chave, '210210')]);
      FiscalManifestacaoService.transporte = sefaz.transporte;
      const id = (await nota(chave)).id;

      const res = await manifestar(tokenGerente, id, { tipo: 'CIENCIA' });
      expect(res.status).toBe(200);
      expect(res.body.resultado).toMatchObject({ situacao: 'REGISTRADA', cstat: 135, protocolo: '891260000000001' });
      expect(res.body.nota.manifestacao).toBe('CIENCIA');
      expect(res.body.nota.manifestacoes[0]).toMatchObject({ tipo: 'CIENCIA', origem: 'MANUAL', protocolo: '891260000000001', usuarioNome: expect.any(String) });
      expect(res.body.nota.manifestacoes[0].xmlEnviado).toBeUndefined();

      expect(sefaz.pedidos).toHaveLength(1);
      expect(sefaz.pedidos[0].url).toBe('https://hom.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx');
      expect(sefaz.pedidos[0].acao).toContain('NFeRecepcaoEvento4');
      expect(sefaz.pedidos[0].corpo).toContain('<tpEvento>210210</tpEvento>');
      expect(sefaz.pedidos[0].corpo).toContain(`<chNFe>${chave}</chNFe>`);
      expect(sefaz.pedidos[0].corpo).toContain('<Signature xmlns="http://www.w3.org/2000/09/xmldsig#">');
      const h = await historico(chave);
      expect(h).toHaveLength(1);
      expect(h[0].xmlEnviado).toContain('<Signature');
    });

    it('confirmação pode vir direto ou depois da ciência; depois da decisão final nada mais é aceito', async () => {
      const { org, tokenGerente } = await pronto();
      const [chave] = await notasEmResumo(org.id, 1);
      const id = (await nota(chave)).id;
      FiscalManifestacaoService.transporte = sefazFalsa([registrada(chave, '210210'), registrada(chave, '210200', '891260000000002')]).transporte;
      expect((await manifestar(tokenGerente, id, { tipo: 'CIENCIA' })).status).toBe(200);
      expect((await manifestar(tokenGerente, id, { tipo: 'CIENCIA' })).status).toBe(409);
      expect((await manifestar(tokenGerente, id, { tipo: 'CONFIRMACAO' })).body.nota.manifestacao).toBe('CONFIRMACAO');
      const de = await manifestar(tokenGerente, id, { tipo: 'CONFIRMACAO' });
      expect(de.status).toBe(409);
      expect(de.body.message ?? de.body.error).toMatch(/decisão final/);
      expect(await historico(chave)).toHaveLength(2);
    });

    it('desconhecimento e "operação não realizada" são só do ADMIN; a justificativa é obrigatória (15 a 255)', async () => {
      const { org, tokenAdmin, tokenGerente } = await pronto();
      const [chave] = await notasEmResumo(org.id, 1);
      const id = (await nota(chave)).id;
      const sefaz = sefazFalsa([registrada(chave, '210240')]);
      FiscalManifestacaoService.transporte = sefaz.transporte;

      expect((await manifestar(tokenGerente, id, { tipo: 'DESCONHECIMENTO' })).status).toBe(403);
      expect((await manifestar(tokenGerente, id, { tipo: 'NAO_REALIZADA', justificativa: 'x'.repeat(30) })).status).toBe(403);
      expect((await manifestar(tokenAdmin, id, { tipo: 'NAO_REALIZADA' })).status).toBe(422);
      expect((await manifestar(tokenAdmin, id, { tipo: 'NAO_REALIZADA', justificativa: 'curta' })).status).toBe(422);
      expect(sefaz.pedidos).toHaveLength(0);

      const ok = await manifestar(tokenAdmin, id, { tipo: 'NAO_REALIZADA', justificativa: 'Mercadoria não foi entregue na loja' });
      expect(ok.status).toBe(200);
      expect(sefaz.pedidos[0].corpo).toContain('<xJust>Mercadoria não foi entregue na loja</xJust>');
      expect((await nota(chave)).manifestacao).toBe('NAO_REALIZADA');
    });

    it('rejeição da SEFAZ: 422 com o motivo, nada muda na nota e o histórico guarda a rejeição', async () => {
      const { org, tokenGerente } = await pronto();
      const [chave] = await notasEmResumo(org.id, 1);
      const id = (await nota(chave)).id;
      FiscalManifestacaoService.transporte = sefazFalsa([respostaEventos(128, 'Lote processado', [{ chave, tpEvento: '210210', cStat: 650, motivo: 'Evento de Ciencia anterior a data de emissao' }])]).transporte;
      const res = await manifestar(tokenGerente, id, { tipo: 'CIENCIA' });
      expect(res.status).toBe(422);
      expect(JSON.stringify(res.body)).toContain('650');
      expect((await nota(chave)).manifestacao).toBe('SEM_MANIFESTACAO');
      expect((await historico(chave))[0]).toMatchObject({ situacao: 'REJEITADA', cstat: 650, protocolo: null });
    });

    it('duplicidade (573): a SEFAZ já tinha o evento — a nota passa a refletir isso, mas o usuário é avisado', async () => {
      const { org, tokenGerente } = await pronto();
      const [chave] = await notasEmResumo(org.id, 1);
      const id = (await nota(chave)).id;
      FiscalManifestacaoService.transporte = sefazFalsa([respostaEventos(128, 'ok', [{ chave, tpEvento: '210210', cStat: 573, motivo: 'Duplicidade de evento' }])]).transporte;
      expect((await manifestar(tokenGerente, id, { tipo: 'CIENCIA' })).status).toBe(422);
      expect((await nota(chave)).manifestacao).toBe('CIENCIA');
    });

    it('lote recusado inteiro (certificado/schema) e falha de rede: não altera a nota', async () => {
      const { org, tokenGerente } = await pronto();
      const [c1, c2] = await notasEmResumo(org.id, 2);
      const [n1, n2] = [await nota(c1), await nota(c2)];
      FiscalManifestacaoService.transporte = sefazFalsa([respostaEventos(215, 'Rejeicao: Falha no schema XML'), new Error('ECONNRESET')]).transporte;
      const a = await manifestar(tokenGerente, n1.id, { tipo: 'CIENCIA' });
      expect(a.status).toBe(422);
      expect(JSON.stringify(a.body)).toContain('215');
      const b = await manifestar(tokenGerente, n2.id, { tipo: 'CIENCIA' });
      expect(b.status).toBe(502);
      expect((await historico(c2))[0].situacao).toBe('FALHOU');
      expect((await nota(c1)).manifestacao).toBe('SEM_MANIFESTACAO');
      expect((await nota(c2)).manifestacao).toBe('SEM_MANIFESTACAO');
    });

    it('nota cancelada não é manifestada; produção usa o endereço de produção; sem certificado não envia', async () => {
      const { org, tokenGerente } = await pronto();
      const [chave] = await notasEmResumo(org.id, 1);
      const n = await nota(chave);
      await AppDataSource.getRepository(FiscalNota).update({ id: n.id }, { situacao: 'CANCELADA' });
      const sefaz = sefazFalsa([]);
      FiscalManifestacaoService.transporte = sefaz.transporte;
      expect((await manifestar(tokenGerente, n.id, { tipo: 'CIENCIA' })).status).toBe(409);
      expect(sefaz.pedidos).toHaveLength(0);

      await AppDataSource.getRepository(FiscalNota).update({ id: n.id }, { situacao: 'AUTORIZADA' });
      await AppDataSource.getRepository(FiscalConfiguracao).update({ organizacaoId: org.id }, { ambiente: 1 });
      sefaz.fila.push(registrada(chave, '210210'));
      expect((await manifestar(tokenGerente, n.id, { tipo: 'CIENCIA' })).status).toBe(200);
      expect(sefaz.pedidos[0].url).toBe('https://www.nfe.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx');
      expect(sefaz.pedidos[0].corpo).toContain('<tpAmb>1</tpAmb>');

      await AppDataSource.query(`UPDATE fiscal_certificados SET ativo = false`);
      await AppDataSource.getRepository(FiscalNota).update({ id: n.id }, { manifestacao: 'SEM_MANIFESTACAO' });
      expect((await manifestar(tokenGerente, n.id, { tipo: 'CIENCIA' })).status).toBe(409);
    });

    it('um evento antigo que chega depois (NSU fora de ordem) não desfaz a decisão final', async () => {
      const { org, tokenGerente } = await pronto();
      const [chave] = await notasEmResumo(org.id, 1);
      const id = (await nota(chave)).id;
      FiscalManifestacaoService.transporte = sefazFalsa([registrada(chave, '210200')]).transporte;
      await manifestar(tokenGerente, id, { tipo: 'CONFIRMACAO' });
      FiscalDistribuicaoService.transporte = sefazFalsa([respostaSoap(138, 'ok', 5, 5, [docProcEvento(5, chave, '210210')])]).transporte;
      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', depois(61));
      expect((await nota(chave)).manifestacao).toBe('CONFIRMACAO');
    });
  });

  describe('ciência automática', () => {
    it('desligada por padrão: a consulta não manifesta nada', async () => {
      const { org } = await pronto();
      const sefaz = sefazFalsa([]);
      FiscalManifestacaoService.transporte = sefaz.transporte;
      await notasEmResumo(org.id, 2);
      expect(sefaz.pedidos).toHaveLength(0);
      expect(await AppDataSource.getRepository(FiscalManifestacao).count()).toBe(0);
    });

    it('ligada: depois da consulta manda a ciência das notas em resumo num lote só, e nada além da ciência', async () => {
      const { org } = await pronto({ cienciaAutomatica: true, automaticoAPartirDe: '2026-12-01' });
      const [c1, c2, c3] = [chaveNfe(1), chaveNfe(2), chaveNfe(3)];
      const sefaz = sefazFalsa([respostaEventos(128, 'ok', [c1, c2].map((c, i) => ({ chave: c, tpEvento: '210210', cStat: 135, motivo: 'registrado', protocolo: `89126000000000${i + 1}` })))]);
      FiscalManifestacaoService.transporte = sefaz.transporte;
      FiscalDistribuicaoService.transporte = sefazFalsa([respostaSoap(138, 'ok', 3, 3, [docResNFe(1, c1), docResNFe(2, c2), docResNFe(3, c3), docProcEvento(4, c3)])]).transporte;
      const r = await FiscalDistribuicaoService.executar(org.id, 'AGENDADA', T0);
      expect(r.sucesso).toBe(true);

      expect(sefaz.pedidos).toHaveLength(1);
      expect(sefaz.pedidos[0].corpo.match(/<evento /g)).toHaveLength(2); // a c3 está cancelada: fica de fora
      expect([...sefaz.pedidos[0].corpo.matchAll(/<tpEvento>(\d+)<\/tpEvento>/g)].map((m) => m[1])).toEqual(['210210', '210210']);
      expect((await nota(c1)).manifestacao).toBe('CIENCIA');
      expect((await nota(c2)).manifestacao).toBe('CIENCIA');
      expect((await nota(c3)).manifestacao).toBe('SEM_MANIFESTACAO');
      expect((await historico(c1))[0]).toMatchObject({ origem: 'AUTOMATICA', usuarioNome: null, protocolo: '891260000000001' });
    });

    it('trava de data: notas emitidas antes da data inicial ficam de fora da ciência automática, mas dá para dar ciência manual', async () => {
      const { org, tokenGerente } = await pronto({ cienciaAutomatica: true, automaticoAPartirDe: '2026-12-06' }); // as notas de teste foram emitidas em 05/12
      const chave = chaveNfe(11);
      const sefaz = sefazFalsa([]);
      FiscalManifestacaoService.transporte = sefaz.transporte;
      FiscalDistribuicaoService.transporte = sefazFalsa([respostaSoap(138, 'ok', 1, 1, [docResNFe(1, chave)])]).transporte;
      await FiscalDistribuicaoService.executar(org.id, 'AGENDADA', T0);
      expect(sefaz.pedidos).toHaveLength(0);
      expect((await nota(chave)).manifestacao).toBe('SEM_MANIFESTACAO');

      sefaz.fila.push(registrada(chave, '210210'));
      expect((await manifestar(tokenGerente, (await nota(chave)).id, { tipo: 'CIENCIA' })).status).toBe(200);
    });

    it('falha de comunicação não derruba a consulta nem repete a tentativa antes do prazo', async () => {
      const { org } = await pronto({ cienciaAutomatica: true, automaticoAPartirDe: '2026-12-01' });
      const chave = chaveNfe(9);
      const sefaz = sefazFalsa([new Error('ETIMEDOUT')]);
      FiscalManifestacaoService.transporte = sefaz.transporte;
      FiscalDistribuicaoService.transporte = sefazFalsa([respostaSoap(138, 'ok', 1, 1, [docResNFe(1, chave)])]).transporte;
      const r = await FiscalDistribuicaoService.executar(org.id, 'AGENDADA', T0);
      expect(r.sucesso).toBe(true);
      expect((await historico(chave))[0].situacao).toBe('FALHOU');

      const total = await FiscalManifestacaoService.cienciaAutomatica(org.id, depois(30));
      expect(total.enviadas).toBe(0); // 30 min depois ainda está no prazo de espera
      expect(sefaz.pedidos).toHaveLength(1);

      sefaz.fila.push(registrada(chave, '210210'));
      const depoisDoPrazo = await FiscalManifestacaoService.cienciaAutomatica(org.id, depois(7 * 60));
      expect(depoisDoPrazo).toMatchObject({ enviadas: 1, registradas: 1 });
      expect((await nota(chave)).manifestacao).toBe('CIENCIA');
    });

    it('só o ADMIN liga a opção, e só com certificado', async () => {
      const org = await criarOrganizacao();
      const admin = await criarAdmin(org.id);
      const token = gerarToken(admin);
      const atual = (await request(app).get('/api/fiscal/configuracao').set(auth(token))).body;
      const semData = await request(app).put('/api/fiscal/configuracao').set(auth(token)).send({ ...atual, cienciaAutomatica: true });
      expect(semData.status).toBe(422); // a trava de data é obrigatória
      const sem = await request(app).put('/api/fiscal/configuracao').set(auth(token)).send({ ...atual, cienciaAutomatica: true, automaticoAPartirDe: '2026-12-01' });
      expect(sem.status).toBe(409);
      expect((await request(app).put('/api/fiscal/certificado').set(auth(token)).send({ arquivoBase64: pfx.base64, senha: pfx.senha })).status).toBe(200);
      const com = await request(app).put('/api/fiscal/configuracao').set(auth(token)).send({ ...atual, cienciaAutomatica: true, automaticoAPartirDe: '2026-12-01' });
      expect(com.status).toBe(200);
      expect(com.body.cienciaAutomatica).toBe(true);
    });
  });
});
