import request from 'supertest';
import { createApp } from '../app';
import { AppDataSource } from '../config/data-source';
import { FiscalConfiguracao, FiscalConsulta, FiscalEmail, FiscalEnvioLote, FiscalNota } from '../models/Fiscal';
import { PerfilUsuario } from '../models/Usuario';
import { rodarCicloFiscal } from '../jobs/fiscalJob';
import { FiscalDistribuicaoService } from '../services/FiscalDistribuicaoService';
import { FiscalEmailService } from '../services/FiscalEmailService';
import { dividirEmGrupos, FiscalEnvioXmlService } from '../services/FiscalEnvioXmlService';
import { resetDb } from '../tests/helpers/db';
import { criarAdmin, criarOrganizacao, gerarToken } from '../tests/helpers/factory';
import { chaveNfe, docProcNFe, docResNFe, enviadorFalso, gerarPfx, respostaSoap, sefazFalsa } from '../tests/helpers/fiscal';
import { diaEmRecife, loteDevido, proximoLote } from '../utils/fiscal/horarioLote';

const MIN = 60_000;
const T0 = new Date('2026-12-07T13:00:00Z'); // 10:00 em Recife (depois das 06:30 do lote)
const depois = (minutos: number, base = T0) => new Date(base.getTime() + minutos * MIN);

describe('Monitor Fiscal — envio inteligente de XML', () => {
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

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const config = (orgId: string) => AppDataSource.getRepository(FiscalConfiguracao).findOneOrFail({ where: { organizacaoId: orgId } });
  const emails = (orgId: string) => AppDataSource.getRepository(FiscalEmail).find({ where: { organizacaoId: orgId }, order: { criadoEm: 'ASC' } });
  const usarSefaz = (respostas: Parameters<typeof sefazFalsa>[0]) => {
    const sefaz = sefazFalsa(respostas);
    FiscalDistribuicaoService.transporte = sefaz.transporte;
    return sefaz;
  };

  /** Org pronta (certificado + consulta ligada + destinatário). O modo de envio fica no padrão (LOTE, 06:30), salvo `modo`. */
  async function pronto(configExtra: Record<string, unknown> = {}) {
    const org = await criarOrganizacao();
    const admin = await criarAdmin(org.id);
    const gerente = await criarAdmin(org.id, { perfil: PerfilUsuario.GERENTE });
    const tokenAdmin = gerarToken(admin);
    expect((await request(app).put('/api/fiscal/certificado').set(auth(tokenAdmin)).send({ arquivoBase64: pfx.base64, senha: pfx.senha })).status).toBe(200);
    const atual = (await request(app).get('/api/fiscal/configuracao').set(auth(tokenAdmin))).body;
    const res = await request(app)
      .put('/api/fiscal/configuracao')
      .set(auth(tokenAdmin))
      .send({ ...atual, consultaAtiva: true, emailsDestino: ['compras@drogariacenter.com.br'], ...configExtra });
    expect(res.status).toBe(200);
    return { org, tokenAdmin, tokenGerente: gerarToken(gerente) };
  }

  /** A SEFAZ entrega `numeros.length` NF-e completas e o serviço as guarda. */
  async function receber(orgId: string, numeros: number[], extra: Parameters<typeof docProcNFe>[2] = {}, quando = T0) {
    usarSefaz([respostaSoap(138, 'ok', numeros.length, numeros.length, numeros.map((n, i) => docProcNFe(i + 1, chaveNfe(n), extra)))]);
    await FiscalDistribuicaoService.executar(orgId, 'MANUAL', quando);
  }

  // ------------------------------------------------------------------ padrões e configuração

  it('padrão: modo LOTE às 06:30, em organização nova', async () => {
    const { org, tokenGerente } = await pronto();
    const c = await config(org.id);
    expect(c.modoEnvioXml).toBe('LOTE');
    expect(c.horarioEnvioLote).toBe('06:30');
    const res = await request(app).get('/api/fiscal/configuracao').set(auth(tokenGerente));
    expect(res.body).toMatchObject({ modoEnvioXml: 'LOTE', horarioEnvioLote: '06:30' });
  });

  it('o horário e o modo podem ser alterados (só ADMIN); valores inválidos são recusados', async () => {
    const { org, tokenAdmin, tokenGerente } = await pronto();
    const ok = await request(app).put('/api/fiscal/configuracao/envio-xml').set(auth(tokenAdmin)).send({ modoEnvioXml: 'LOTE', horarioEnvioLote: '07:45' });
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ modoEnvioXml: 'LOTE', horarioEnvioLote: '07:45' });
    expect((await config(org.id)).horarioEnvioLote).toBe('07:45');

    expect((await request(app).put('/api/fiscal/configuracao/envio-xml').set(auth(tokenAdmin)).send({ modoEnvioXml: 'IMEDIATO', horarioEnvioLote: '07:45' })).status).toBe(200);
    expect((await config(org.id)).modoEnvioXml).toBe('IMEDIATO');

    for (const ruim of [{ modoEnvioXml: 'LOTE', horarioEnvioLote: '25:00' }, { modoEnvioXml: 'LOTE', horarioEnvioLote: '6:30' }, { modoEnvioXml: 'SEMANAL', horarioEnvioLote: '06:30' }]) {
      expect((await request(app).put('/api/fiscal/configuracao/envio-xml').set(auth(tokenAdmin)).send(ruim)).status).toBe(422);
    }
    // o gerente enxerga, mas não altera
    expect((await request(app).put('/api/fiscal/configuracao/envio-xml').set(auth(tokenGerente)).send({ modoEnvioXml: 'LOTE', horarioEnvioLote: '08:00' })).status).toBe(403);
    expect((await config(org.id)).horarioEnvioLote).toBe('07:45');
  });

  // ------------------------------------------------------------------ identificar e guardar

  it('identifica e guarda a NF-e nova (XML completo), sem mandar e-mail no modo LOTE', async () => {
    const { org } = await pronto();
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [101, 102]);
    const notas = await AppDataSource.getRepository(FiscalNota).find({ where: { organizacaoId: org.id } });
    expect(notas).toHaveLength(2);
    expect(notas.every((n) => n.tipoDocumento === 'COMPLETA' && n.xml && n.origem === 'SEFAZ')).toBe(true);
    // a fila individual não manda XML em modo LOTE
    await FiscalEmailService.processarFila(org.id, T0);
    expect(falso.enviados).toHaveLength(0);
    const xml = (await emails(org.id)).filter((e) => e.tipo === 'XML');
    expect(xml).toHaveLength(2);
    expect(xml.every((e) => e.situacao === 'PENDENTE')).toBe(true);
  });

  // ------------------------------------------------------------------ modo IMEDIATO

  it('IMEDIATO: um e-mail por NF-e, assim que o XML existe, e nunca de novo', async () => {
    const { org } = await pronto({});
    await AppDataSource.getRepository(FiscalConfiguracao).update({ organizacaoId: org.id }, { modoEnvioXml: 'IMEDIATO' });
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [111, 112]);
    await FiscalEmailService.processarFila(org.id, T0);
    expect(falso.enviados).toHaveLength(2);
    for (const msg of falso.enviados) expect(msg.attachments.filter((a) => a.filename.endsWith('.xml'))).toHaveLength(1);
    await FiscalEmailService.processarFila(org.id, depois(10));
    await FiscalEnvioXmlService.executarSeDevido(org.id, depois(20));
    expect(falso.enviados).toHaveLength(2);
    // ficam no histórico
    const lotes = await AppDataSource.getRepository(FiscalEnvioLote).find({ where: { organizacaoId: org.id } });
    expect(lotes).toHaveLength(2);
    expect(lotes.every((l) => l.modo === 'IMEDIATO' && l.situacao === 'ENVIADO' && l.quantidade === 1)).toBe(true);
  });

  // ------------------------------------------------------------------ modo LOTE

  it('LOTE: espera o horário; no horário manda UM e-mail com cada XML anexado (sem ZIP) e o assunto combinado', async () => {
    const { org } = await pronto({});
    await AppDataSource.getRepository(FiscalConfiguracao).update({ organizacaoId: org.id }, { horarioEnvioLote: '23:00' });
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [121, 122, 123]);

    // 10:00 em Recife: o lote das 23:00 ainda não chegou
    expect(await FiscalEnvioXmlService.executarSeDevido(org.id, T0)).toBeNull();
    expect(falso.enviados).toHaveLength(0);

    // 23:30 do mesmo dia: roda
    const r = await FiscalEnvioXmlService.executarSeDevido(org.id, depois(13 * 60 + 30));
    expect(r).toMatchObject({ origem: 'AGENDADO', emails: 1, xmlEnviados: 3, falhas: 0 });
    expect(falso.enviados).toHaveLength(1);
    const [msg] = falso.enviados;
    expect(msg.attachments).toHaveLength(3);
    expect(msg.attachments.every((a) => a.filename.endsWith('.xml') && !a.filename.endsWith('.zip'))).toBe(true);
    expect(msg.subject).toMatch(/^Drogaria Center \| XML de NF-e \| \d{2}\/\d{2}\/\d{4} \| 3 documentos$/);
    for (const n of [121, 122, 123]) expect(msg.html).toContain(chaveNfe(n));
    expect(msg.to).toEqual(['compras@drogariacenter.com.br']);
    expect((await emails(org.id)).filter((e) => e.tipo === 'XML').every((e) => e.situacao === 'ENVIADO' && e.enviadoEm && e.loteId)).toBe(true);
    expect((await config(org.id)).ultimoLoteEm).not.toBeNull();
  });

  it('LOTE: o lote do dia roda uma vez só, mesmo chamado várias vezes', async () => {
    const { org } = await pronto();
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [131]);
    expect(await FiscalEnvioXmlService.executarSeDevido(org.id, T0)).toMatchObject({ emails: 1 });
    await receber(org.id, [132], {}, depois(61)); // chega depois do lote
    expect(await FiscalEnvioXmlService.executarSeDevido(org.id, depois(70))).toBeNull(); // o próximo é amanhã
    expect(falso.enviados).toHaveLength(1);
    // amanhã 06:30 em Recife = 09:30Z
    expect(await FiscalEnvioXmlService.executarSeDevido(org.id, new Date('2026-12-08T09:35:00Z'))).toMatchObject({ emails: 1, xmlEnviados: 1 });
    expect(falso.enviados).toHaveLength(2);
    expect(falso.enviados[1].attachments).toHaveLength(1);
  });

  it('LOTE: sem documento novo não manda e-mail nenhum', async () => {
    const { org } = await pronto();
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    const r = await FiscalEnvioXmlService.executarSeDevido(org.id, T0);
    expect(r).toMatchObject({ motivo: 'SEM_DOCUMENTOS', emails: 0 });
    expect(falso.tentativas).toHaveLength(0);
    expect(await AppDataSource.getRepository(FiscalEnvioLote).count()).toBe(0);
  });

  it('LOTE: nota só em resumo não gera e-mail sozinha; quando o XML chega, o aviso é dispensado e sai um XML só', async () => {
    const { org } = await pronto();
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    const chave = chaveNfe(141);
    usarSefaz([respostaSoap(138, 'ok', 1, 1, [docResNFe(1, chave)])]);
    await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
    // só resumo: não há XML para mandar
    expect(await FiscalEnvioXmlService.executar(org.id, 'MANUAL', depois(5))).toMatchObject({ motivo: 'SEM_DOCUMENTOS' });
    expect(falso.enviados).toHaveLength(0);
    // chega o XML completo
    usarSefaz([respostaSoap(138, 'ok', 2, 2, [docProcNFe(2, chave)])]);
    await FiscalDistribuicaoService.executar(org.id, 'MANUAL', depois(70));
    const r = await FiscalEnvioXmlService.executar(org.id, 'MANUAL', depois(75));
    expect(r).toMatchObject({ emails: 1, xmlEnviados: 1 });
    expect(falso.enviados).toHaveLength(1);
    const todos = await emails(org.id);
    expect(todos.find((e) => e.tipo === 'AVISO')?.situacao).toBe('DISPENSADO');
    expect(todos.find((e) => e.tipo === 'XML')?.situacao).toBe('ENVIADO');
  });

  // ------------------------------------------------------------------ envio manual

  it('"Enviar XML agora" funciona em qualquer modo, não repete o que já foi enviado e não mexe no horário do lote', async () => {
    const { org, tokenGerente } = await pronto();
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [151, 152]);
    const antes = await config(org.id);
    const res = await request(app).post('/api/fiscal/envios/enviar-agora').set(auth(tokenGerente));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ origem: 'MANUAL', emails: 1, xmlEnviados: 2 });
    expect(falso.enviados).toHaveLength(1);
    expect(falso.enviados[0].attachments).toHaveLength(2);
    const depoisCfg = await config(org.id);
    expect(depoisCfg.ultimoLoteEm).toEqual(antes.ultimoLoteEm); // o agendamento segue intacto
    expect(depoisCfg.horarioEnvioLote).toBe(antes.horarioEnvioLote);

    // de novo: nada pendente, mensagem clara, nenhum e-mail
    const outra = await request(app).post('/api/fiscal/envios/enviar-agora').set(auth(tokenGerente));
    expect(outra.status).toBe(200);
    expect(outra.body).toMatchObject({ emails: 0, motivo: 'SEM_DOCUMENTOS' });
    expect(outra.body.mensagem).toMatch(/novos XML/);
    expect(falso.enviados).toHaveLength(1);

    // e o lote agendado, depois do manual, não reenvia o mesmo
    expect(await FiscalEnvioXmlService.executarSeDevido(org.id, depois(30))).toMatchObject({ motivo: 'SEM_DOCUMENTOS' });
    expect(falso.enviados).toHaveLength(1);
  });

  it('"Enviar XML agora" funciona também no modo IMEDIATO e exige gerente', async () => {
    const { org, tokenGerente } = await pronto();
    await AppDataSource.getRepository(FiscalConfiguracao).update({ organizacaoId: org.id }, { modoEnvioXml: 'IMEDIATO' });
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [161]);
    expect((await request(app).post('/api/fiscal/envios/enviar-agora').set(auth(tokenGerente))).body).toMatchObject({ emails: 1, xmlEnviados: 1 });
    expect((await request(app).post('/api/fiscal/envios/enviar-agora')).status).toBe(401);
  });

  // ------------------------------------------------------------------ duplicidade

  it('a mesma NF-e entregue de novo pela SEFAZ não é cadastrada nem enviada outra vez (e conta como duplicada)', async () => {
    const { org } = await pronto();
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [171]);
    await FiscalEnvioXmlService.executar(org.id, 'MANUAL', depois(1));
    expect(falso.enviados).toHaveLength(1);

    // a SEFAZ entrega o mesmo XML (outro NSU)
    usarSefaz([respostaSoap(138, 'ok', 2, 2, [docProcNFe(2, chaveNfe(171))])]);
    const consulta = await FiscalDistribuicaoService.executar(org.id, 'MANUAL', depois(70));
    expect(consulta.duplicados).toBe(1);
    expect(consulta.notasNovas).toBe(0);
    expect(await AppDataSource.getRepository(FiscalNota).count({ where: { organizacaoId: org.id } })).toBe(1);
    expect((await emails(org.id)).filter((e) => e.tipo === 'XML')).toHaveLength(1);
    expect(await FiscalEnvioXmlService.executar(org.id, 'MANUAL', depois(80))).toMatchObject({ motivo: 'SEM_DOCUMENTOS' });
    expect(falso.enviados).toHaveLength(1);
    expect((await AppDataSource.getRepository(FiscalConsulta).find({ where: { organizacaoId: org.id } })).reduce((s, c) => s + c.duplicados, 0)).toBe(1);
  });

  it('dois envios ao mesmo tempo não mandam o mesmo XML duas vezes', async () => {
    const { org } = await pronto();
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [181, 182, 183]);
    const [a, b] = await Promise.all([FiscalEnvioXmlService.executar(org.id, 'MANUAL', depois(1)), FiscalEnvioXmlService.executar(org.id, 'MANUAL', depois(1))]);
    expect([a.emails, b.emails].sort()).toEqual([0, 1]);
    expect(falso.enviados).toHaveLength(1);
    expect(falso.enviados[0].attachments).toHaveLength(3);
  });

  it('reservas já tomadas por outro processo (PROCESSANDO) ficam de fora do lote', async () => {
    const { org } = await pronto();
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [191, 192]);
    const [primeiro] = (await emails(org.id)).filter((e) => e.tipo === 'XML');
    await AppDataSource.getRepository(FiscalEmail).update({ id: primeiro.id }, { situacao: 'PROCESSANDO', reservadoEm: depois(0) });
    const r = await FiscalEnvioXmlService.executar(org.id, 'MANUAL', depois(2));
    expect(r.xmlEnviados).toBe(1);
    expect(falso.enviados[0].attachments).toHaveLength(1);
    expect((await AppDataSource.getRepository(FiscalEmail).findOneOrFail({ where: { id: primeiro.id } })).situacao).toBe('PROCESSANDO');
  });

  it('reserva antiga travada (servidor reiniciou) vira FALHOU sem reenvio automático', async () => {
    const { org } = await pronto();
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [195]);
    const [xml] = (await emails(org.id)).filter((e) => e.tipo === 'XML');
    await AppDataSource.getRepository(FiscalEmail).update({ id: xml.id }, { situacao: 'PROCESSANDO', reservadoEm: depois(0) });
    await FiscalEmailService.recuperarReservasAntigas(org.id, depois(31));
    const apos = await AppDataSource.getRepository(FiscalEmail).findOneOrFail({ where: { id: xml.id } });
    expect(apos).toMatchObject({ situacao: 'FALHOU', proximaTentativaEm: null });
    expect(apos.erro).toMatch(/interrompido/);
    // nem o lote do dia nem uma retentativa pegam o item travado: nunca reenvia sozinho
    expect(await FiscalEnvioXmlService.executarSeDevido(org.id, depois(600))).toMatchObject({ emails: 0, motivo: 'SEM_DOCUMENTOS' });
    expect(falso.enviados).toHaveLength(0);
    expect((await AppDataSource.getRepository(FiscalEmail).findOneOrFail({ where: { id: xml.id } })).situacao).toBe('FALHOU');
  });

  // ------------------------------------------------------------------ falhas

  it('falha no envio: o XML continua pendente (FALHOU, com nova tentativa), nada é marcado como enviado, e a nova tentativa envia', async () => {
    const { org } = await pronto();
    const falso = enviadorFalso([new Error('SMTP caiu')]);
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [201, 202]);
    const r = await FiscalEnvioXmlService.executarSeDevido(org.id, T0);
    expect(r).toMatchObject({ emails: 0, falhas: 2 });
    const aposFalha = (await emails(org.id)).filter((e) => e.tipo === 'XML');
    expect(aposFalha.every((e) => e.situacao === 'FALHOU' && e.tentativas === 1 && e.proximaTentativaEm && e.enviadoEm === null && /SMTP caiu/.test(e.erro ?? ''))).toBe(true);
    const lote = await AppDataSource.getRepository(FiscalEnvioLote).findOneOrFail({ where: { organizacaoId: org.id } });
    expect(lote).toMatchObject({ situacao: 'FALHOU', quantidade: 0 });
    expect(lote.erro).toMatch(/SMTP caiu/);

    // antes da hora da nova tentativa: nada
    expect(await FiscalEnvioXmlService.executarSeDevido(org.id, depois(5))).toBeNull();
    // depois dela: reenvia (retentativa) e só uma vez
    const retentativa = await FiscalEnvioXmlService.executarSeDevido(org.id, depois(20));
    expect(retentativa).toMatchObject({ origem: 'RETENTATIVA', emails: 1, xmlEnviados: 2 });
    expect(falso.enviados).toHaveLength(1);
    expect((await emails(org.id)).filter((e) => e.tipo === 'XML').every((e) => e.situacao === 'ENVIADO')).toBe(true);
    expect(await FiscalEnvioXmlService.executarSeDevido(org.id, depois(40))).toBeNull();
  });

  it('o envio manual também retoma o que falhou, sem esperar a hora da nova tentativa', async () => {
    const { org } = await pronto();
    const falso = enviadorFalso([new Error('fora do ar')]);
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [211]);
    await FiscalEnvioXmlService.executar(org.id, 'MANUAL', depois(1));
    expect((await emails(org.id)).find((e) => e.tipo === 'XML')?.situacao).toBe('FALHOU');
    expect(await FiscalEnvioXmlService.executar(org.id, 'MANUAL', depois(2))).toMatchObject({ emails: 1, xmlEnviados: 1 });
    expect((await emails(org.id)).find((e) => e.tipo === 'XML')?.situacao).toBe('ENVIADO');
  });

  it('a falha de e-mail não interrompe a consulta à SEFAZ (nem o avanço do NSU)', async () => {
    const { org } = await pronto();
    FiscalEmailService.enviador = async () => {
      throw new Error('SMTP fora do ar');
    };
    usarSefaz([respostaSoap(138, 'ok', 1, 1, [docProcNFe(1, chaveNfe(221))])]);
    await expect(rodarCicloFiscal()).resolves.toBeUndefined();
    const c = await config(org.id);
    expect(c.ultNsu).toBe('000000000000001'); // a consulta rodou e o NSU avançou
    expect(await AppDataSource.getRepository(FiscalNota).count({ where: { organizacaoId: org.id } })).toBe(1);
    // e o lote, quando falha, é registrado e tentado de novo mais tarde
    const xml = (await emails(org.id)).find((e) => e.tipo === 'XML');
    expect(['FALHOU', 'PENDENTE']).toContain(xml?.situacao);
  });

  it('a consulta à SEFAZ não depende do modo: mesmos NSU/notas em IMEDIATO e em LOTE', async () => {
    const resultados: string[] = [];
    for (const modo of ['IMEDIATO', 'LOTE'] as const) {
      await resetDb();
      const { org } = await pronto();
      await AppDataSource.getRepository(FiscalConfiguracao).update({ organizacaoId: org.id }, { modoEnvioXml: modo });
      FiscalEmailService.enviador = enviadorFalso().enviador;
      const sefaz = usarSefaz([respostaSoap(138, 'ok', 2, 2, [docProcNFe(1, chaveNfe(231)), docResNFe(2, chaveNfe(232))])]);
      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      const c = await config(org.id);
      resultados.push(`${sefaz.pedidos.length}|${c.ultNsu}|${c.maxNsu}|${await AppDataSource.getRepository(FiscalNota).count({ where: { organizacaoId: org.id } })}`);
    }
    expect(resultados[0]).toBe(resultados[1]);
  });

  // ------------------------------------------------------------------ tamanho

  it('acima do limite de tamanho: divide em vários e-mails (XML individuais, sem repetir nenhum)', async () => {
    const { org } = await pronto({ limiteAnexosMb: 1 });
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [241, 242, 243], { preenchimento: 600_000 }); // ~600 KB cada: só 1 cabe por e-mail de 1 MB
    const r = await FiscalEnvioXmlService.executar(org.id, 'MANUAL', depois(1));
    expect(r).toMatchObject({ emails: 3, xmlEnviados: 3, falhas: 0 });
    expect(falso.enviados).toHaveLength(3);
    const nomes = falso.enviados.flatMap((m) => m.attachments.map((a) => a.filename));
    expect(nomes).toHaveLength(3);
    expect(new Set(nomes).size).toBe(3);
    expect(falso.enviados[0].subject).toMatch(/\(parte 1\/3\)$/);
    expect(falso.enviados[2].subject).toMatch(/\(parte 3\/3\)$/);
    const lotes = await AppDataSource.getRepository(FiscalEnvioLote).find({ where: { organizacaoId: org.id }, order: { parte: 'ASC' } });
    expect(lotes.map((l) => l.parte)).toEqual([1, 2, 3]);
    expect(new Set(lotes.map((l) => l.execucaoId)).size).toBe(1);
  });

  it('um XML maior que o limite não vai anexado: vai por link, no mesmo e-mail, e conta como enviado', async () => {
    const { org } = await pronto({ limiteAnexosMb: 1 });
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [251, 252]);
    await receber(org.id, [253], { preenchimento: 1_300_000 }, depois(70));
    const r = await FiscalEnvioXmlService.executar(org.id, 'MANUAL', depois(80));
    expect(r).toMatchObject({ emails: 1, xmlEnviados: 3 });
    const [msg] = falso.enviados;
    expect(msg.attachments).toHaveLength(2);
    expect(msg.html).toMatch(/Não foram anexados \(1\)/);
    expect(msg.html).toMatch(/\/gerente\/fiscal\/notas\?nota=/);
    expect((await emails(org.id)).filter((e) => e.tipo === 'XML' && e.porLink)).toHaveLength(1);
  });

  it('dividirEmGrupos respeita tamanho e teto de anexos, mantendo a ordem', () => {
    const docs = [100, 100, 100, 100, 100].map((bytes, i) => ({ bytes, i }));
    expect(dividirEmGrupos(docs, 250).grupos.map((g) => g.map((d) => d.i))).toEqual([[0, 1], [2, 3], [4]]);
    expect(dividirEmGrupos(docs, 10_000, 2).grupos.map((g) => g.length)).toEqual([2, 2, 1]);
    const { grupos, grandes } = dividirEmGrupos([{ bytes: 50 }, { bytes: 900 }, { bytes: 50 }], 100);
    expect(grupos).toEqual([[{ bytes: 50 }, { bytes: 50 }]]);
    expect(grandes).toEqual([{ bytes: 900 }]);
  });

  // ------------------------------------------------------------------ histórico e Central

  it('histórico: registra data, modo, quantidade, notas, chaves, destino e o estado de cada documento', async () => {
    const { org, tokenGerente } = await pronto();
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [261, 262]);
    await FiscalEnvioXmlService.executarSeDevido(org.id, T0);

    const lista = await request(app).get('/api/fiscal/envios').set(auth(tokenGerente));
    expect(lista.status).toBe(200);
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0]).toMatchObject({ origem: 'AGENDADO', modo: 'LOTE', situacao: 'ENVIADO', quantidade: 2, totalItens: 2, destinatarios: ['compras@drogariacenter.com.br'] });
    expect(lista.body[0].itens).toBeUndefined(); // a lista é leve; os itens vêm no detalhe

    const detalhe = await request(app).get(`/api/fiscal/envios/${lista.body[0].id}`).set(auth(tokenGerente));
    expect(detalhe.status).toBe(200);
    expect(detalhe.body.itens).toHaveLength(2);
    expect(detalhe.body.itens.map((i: { chave: string }) => i.chave).sort()).toEqual([chaveNfe(261), chaveNfe(262)].sort());
    expect(detalhe.body.itens.every((i: { situacaoAtual: string; resultado: string }) => i.situacaoAtual === 'ENVIADO' && i.resultado === 'ANEXADO')).toBe(true);
    expect(detalhe.body.itens[0]).toMatchObject({ emitenteNome: expect.any(String), tipo: 'XML' });

    // outra organização não enxerga
    const outra = await pronto();
    expect((await request(app).get(`/api/fiscal/envios/${lista.body[0].id}`).set(auth(outra.tokenGerente))).status).toBe(404);
    expect((await request(app).get('/api/fiscal/envios').set(auth(outra.tokenGerente))).body).toHaveLength(0);
  });

  it('Central: indicadores do painel (armazenados, pendentes, enviados hoje, duplicados, falhas, próximo envio, modo)', async () => {
    const { org, tokenGerente } = await pronto();
    const falso = enviadorFalso();
    FiscalEmailService.enviador = falso.enviador;
    await receber(org.id, [271, 272, 273]);
    let painel = (await request(app).get('/api/fiscal/painel').set(auth(tokenGerente))).body;
    expect(painel).toMatchObject({ modoEnvioXml: 'LOTE', horarioEnvioLote: '06:30', xmlArmazenados: 3, xmlPendentes: 3, xmlEnviadosHoje: 0, xmlFalhos: 0, ultimoEnvioEm: null });
    expect(painel.proximoEnvioEm).not.toBeNull();

    await FiscalEnvioXmlService.executar(org.id, 'MANUAL', new Date());
    painel = (await request(app).get('/api/fiscal/painel').set(auth(tokenGerente))).body;
    expect(painel).toMatchObject({ xmlPendentes: 0, xmlEnviadosHoje: 3 });
    expect(painel.ultimoEnvioEm).not.toBeNull();
  });

  // ------------------------------------------------------------------ regras de horário

  describe('horário do lote (Recife)', () => {
    const agenda = (h: string, ultimo: string | null = null) => ({ horarioEnvioLote: h, ultimoLoteEm: ultimo ? new Date(ultimo) : null });
    it('só é devido depois do horário e uma vez por dia (inclusive fim de semana)', () => {
      // 09:00Z = 06:00 em Recife: ainda não
      expect(loteDevido(agenda('06:30'), new Date('2026-12-07T09:00:00Z'))).toBe(false);
      expect(loteDevido(agenda('06:30'), new Date('2026-12-07T09:30:00Z'))).toBe(true);
      expect(loteDevido(agenda('06:30', '2026-12-07T09:31:00Z'), new Date('2026-12-07T20:00:00Z'))).toBe(false);
      expect(loteDevido(agenda('06:30', '2026-12-07T09:31:00Z'), new Date('2026-12-08T09:30:00Z'))).toBe(true);
      // sábado e domingo valem
      expect(new Date('2026-12-12T12:00:00Z').getUTCDay()).toBe(6);
      expect(loteDevido(agenda('06:30', '2026-12-11T09:31:00Z'), new Date('2026-12-12T12:00:00Z'))).toBe(true);
      expect(loteDevido(agenda('06:30', '2026-12-12T09:31:00Z'), new Date('2026-12-13T12:00:00Z'))).toBe(true);
    });
    it('usa o dia de Recife, não o do servidor (02:00Z ainda é o dia anterior em Recife)', () => {
      expect(diaEmRecife(new Date('2026-12-08T02:00:00Z'))).toBe('2026-12-07');
      expect(diaEmRecife(new Date('2026-12-08T03:00:00Z'))).toBe('2026-12-08');
    });
    it('próximo envio: hoje mais tarde, agora (se atrasado) ou amanhã', () => {
      expect(proximoLote(agenda('06:30'), new Date('2026-12-07T08:00:00Z')).toISOString()).toBe('2026-12-07T09:30:00.000Z');
      const atrasado = new Date('2026-12-07T13:00:00Z');
      expect(proximoLote(agenda('06:30'), atrasado).getTime()).toBe(atrasado.getTime());
      expect(proximoLote(agenda('06:30', '2026-12-07T09:31:00Z'), atrasado).toISOString()).toBe('2026-12-08T09:30:00.000Z');
    });
    it('mudar o horário para mais tarde no mesmo dia roda de novo no novo horário; para mais cedo não repete', () => {
      const ja = '2026-12-07T09:31:00Z'; // lote das 06:30 já rodou
      expect(loteDevido(agenda('08:00', ja), new Date('2026-12-07T10:30:00Z'))).toBe(false); // 07:30: ainda não
      expect(loteDevido(agenda('08:00', ja), new Date('2026-12-07T11:30:00Z'))).toBe(true); // 08:30: devido
      expect(loteDevido(agenda('05:00', ja), new Date('2026-12-07T13:00:00Z'))).toBe(false);
    });
  });
});
