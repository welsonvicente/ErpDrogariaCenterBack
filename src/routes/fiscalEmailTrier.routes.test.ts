import request from 'supertest';
import { createApp } from '../app';
import { AppDataSource } from '../config/data-source';
import { FiscalConfiguracao, FiscalEmail, FiscalNota } from '../models/Fiscal';
import { FiscalDistribuicaoService } from '../services/FiscalDistribuicaoService';
import { FiscalEmailService } from '../services/FiscalEmailService';
import { resetDb } from '../tests/helpers/db';
import { criarAdmin, criarOrganizacao, gerarToken } from '../tests/helpers/factory';
import { chaveNfe, docProcNFe, docResNFe, enviadorFalso, gerarPfx, respostaSoap, sefazFalsa } from '../tests/helpers/fiscal';

const T0 = new Date('2026-12-08T13:00:00Z');
const TRIER = 'xml.trier@drogariacenter.com.br';

describe('Monitor Fiscal — e-mail do Trier (só o XML)', () => {
  const app = createApp();
  let pfx: ReturnType<typeof gerarPfx>;
  beforeAll(() => {
    pfx = gerarPfx();
  });
  beforeEach(async () => {
    await resetDb();
    FiscalDistribuicaoService.transporte = undefined;
    FiscalEmailService.enviador = undefined;
  });
  afterAll(() => {
    FiscalDistribuicaoService.transporte = undefined;
    FiscalEmailService.enviador = undefined;
  });

  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  async function pronto(extra: Record<string, unknown> = {}) {
    const org = await criarOrganizacao();
    const admin = await criarAdmin(org.id);
    const token = gerarToken(admin);
    expect((await request(app).put('/api/fiscal/certificado').set(auth(token)).send({ arquivoBase64: pfx.base64, senha: pfx.senha })).status).toBe(200);
    const atual = (await request(app).get('/api/fiscal/configuracao').set(auth(token))).body;
    const res = await request(app).put('/api/fiscal/configuracao').set(auth(token)).send({ ...atual, consultaAtiva: true, emailsDestino: ['compras@drogariacenter.com.br'], emailTrier: TRIER, automaticoAPartirDe: '2026-12-01', ...extra });
    expect(res.status).toBe(200);
    // Esta suíte testa o e-mail do Trier junto com a fila individual da gestão; o envio em lote tem suíte própria.
    await AppDataSource.getRepository(FiscalConfiguracao).update({ organizacaoId: org.id }, { modoEnvioXml: 'IMEDIATO' });
    return { org, token, config: res.body };
  }
  const consultar = async (orgId: string, docs: Parameters<typeof respostaSoap>[4], minutos = 0) => {
    FiscalDistribuicaoService.transporte = sefazFalsa([respostaSoap(138, 'ok', docs!.length, docs!.length, docs)]).transporte;
    await FiscalDistribuicaoService.executar(orgId, 'MANUAL', new Date(T0.getTime() + minutos * 60_000));
  };
  const emailsDe = (tipo: string) => AppDataSource.getRepository(FiscalEmail).find({ where: { tipo: tipo as FiscalEmail['tipo'] } });

  it('nota completa: além do e-mail da gestão, vai um e-mail só com o XML para a caixa do Trier', async () => {
    const { org } = await pronto();
    const chave = chaveNfe(1);
    await consultar(org.id, [docProcNFe(1, chave)]);

    const trier = await emailsDe('TRIER');
    expect(trier).toHaveLength(1);
    expect(trier[0].destinatarios).toEqual([TRIER]);
    expect((await emailsDe('XML'))[0].destinatarios).toEqual(['compras@drogariacenter.com.br']);

    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await FiscalEmailService.processarFila(org.id);
    const paraTrier = falso.enviados.find((m) => m.to.includes(TRIER))!;
    expect(paraTrier.to).toEqual([TRIER]); // a gestão não recebe a cópia enxuta, nem o Trier a completa
    expect(paraTrier.attachments).toHaveLength(1);
    expect(paraTrier.attachments[0]).toMatchObject({ filename: `NFe${chave}.xml`, contentType: 'application/xml' });
    expect(paraTrier.attachments[0].content.toString('utf8')).toContain('<nfeProc');
    expect(paraTrier.html).not.toContain('PharmaMind');
    const paraGestao = falso.enviados.find((m) => m.to.includes('compras@drogariacenter.com.br'))!;
    expect(paraGestao.attachments.map((a) => a.filename)).toEqual([`NFe${chave}.xml`, `DANFE-${chave}.pdf`]);
  });

  it('resumo e nota cancelada não vão para o Trier; quando o resumo vira completo, vai uma vez só', async () => {
    const { org } = await pronto();
    const [c1, c2] = [chaveNfe(2), chaveNfe(3)];
    await consultar(org.id, [docResNFe(1, c1)]);
    expect(await emailsDe('TRIER')).toHaveLength(0);
    await consultar(org.id, [docProcNFe(2, c1), docProcNFe(3, c1)], 61);
    expect(await emailsDe('TRIER')).toHaveLength(1);
    await consultar(org.id, [docResNFe(4, c2, { situacao: 3 })], 122);
    expect(await emailsDe('TRIER')).toHaveLength(1);
  });

  it('sem e-mail do Trier cadastrado nada é enfileirado; e funciona mesmo com o e-mail da gestão desligado', async () => {
    const a = await pronto({ emailTrier: '' });
    expect(a.config.emailTrier).toBeNull();
    await consultar(a.org.id, [docProcNFe(1, chaveNfe(4))]);
    expect(await emailsDe('TRIER')).toHaveLength(0);

    await resetDb();
    const b = await pronto({ enviarEmail: false });
    await consultar(b.org.id, [docProcNFe(1, chaveNfe(5))]);
    expect(await emailsDe('TRIER')).toHaveLength(1);
    expect(await emailsDe('XML')).toHaveLength(0);
  });

  it('trava de data: nota emitida antes da data inicial não vai sozinha ao Trier, mas pode ser enviada à mão; sem data não liga', async () => {
    const { org, token, config } = await pronto({ automaticoAPartirDe: '2026-12-06' }); // notas de teste emitidas em 05/12
    const chave = chaveNfe(8);
    await consultar(org.id, [docProcNFe(1, chave)]);
    expect(await emailsDe('TRIER')).toHaveLength(0);
    const velha = await AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: { chave } });
    FiscalEmailService.enviador = enviadorFalso().enviador;
    expect((await request(app).post(`/api/fiscal/notas/${velha.id}/enviar-trier`).set(auth(token))).status).toBe(202);
    expect(await emailsDe('TRIER')).toHaveLength(1);

    const semData = await request(app).put('/api/fiscal/configuracao').set(auth(token)).send({ ...config, automaticoAPartirDe: '' });
    expect(semData.status).toBe(422);
    const desligado = await request(app).put('/api/fiscal/configuracao').set(auth(token)).send({ ...config, automaticoAPartirDe: '', emailTrier: '', cienciaAutomatica: false });
    expect(desligado.status).toBe(200);
    expect(desligado.body.automaticoAPartirDe).toBeNull();
  });

  it('valida o endereço e permite reenviar o XML de uma nota ao Trier', async () => {
    const { org, token, config } = await pronto();
    const ruim = await request(app).put('/api/fiscal/configuracao').set(auth(token)).send({ ...config, emailTrier: 'isso-nao-e-email' });
    expect(ruim.status).toBe(422);

    const chave = chaveNfe(6);
    await consultar(org.id, [docProcNFe(1, chave), docResNFe(2, chaveNfe(7))]);
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await FiscalEmailService.processarFila(org.id);
    const antes = falso.enviados.filter((m) => m.to.includes(TRIER)).length;

    const nota = await AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: { chave } });
    const resumo = await AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: { chave: chaveNfe(7) } });
    expect((await request(app).post(`/api/fiscal/notas/${nota.id}/enviar-trier`).set(auth(token))).status).toBe(202);
    expect(falso.enviados.filter((m) => m.to.includes(TRIER)).length).toBe(antes + 1);
    expect((await request(app).post(`/api/fiscal/notas/${resumo.id}/enviar-trier`).set(auth(token))).status).toBe(409);
  });
});
