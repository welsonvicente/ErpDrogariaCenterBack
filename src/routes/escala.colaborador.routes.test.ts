import request from 'supertest';
import { createApp } from '../app';
import { resetDb } from '../tests/helpers/db';
import { criarAdmin, criarFuncionario, criarOrganizacao, gerarToken } from '../tests/helpers/factory';
import { somarDias, segundaDaSemana } from '../utils/escalas/tempo';

/** Segunda-feira da semana que vem: sempre no futuro, para o teste não "vencer" com o calendário. */
const hoje = new Date().toISOString().slice(0, 10);
const INICIO = somarDias(segundaDaSemana(hoje), 7);
const FIM = somarDias(INICIO, 6);

const perfilBase = { cargo: 'Balconista', setorPrincipal: 'BALCAO', setoresExtras: ['WHATSAPP'], modelo: 'SEIS_UM', cargaSemanalMin: 2640, diasTrabalhoSemana: null, horarioHabitual: null, horarioFixo: false, intervaloMin: null, diasFolga: [], podeSubstituirEntrega: false, substitutoAtivo: false, ativo: true, observacoes: null };

type TurnoJson = { usuarioId: string; data: string; tipo: string; inicio: string | null; fim: string | null; setor: string | null; origem: string; funcao: string | null; cobrindoUsuarioId: string | null };

describe('escalas — área do colaborador, trocas, relatórios e exportação', () => {
  const app = createApp();
  beforeEach(resetDb);

  const com = (token: string) => ({
    get: (url: string) => request(app).get(`/api/escalas${url}`).set('Authorization', `Bearer ${token}`),
    post: (url: string, corpo: object = {}) => request(app).post(`/api/escalas${url}`).set('Authorization', `Bearer ${token}`).send(corpo),
    put: (url: string, corpo: object) => request(app).put(`/api/escalas${url}`).set('Authorization', `Bearer ${token}`).send(corpo),
  });

  /** Organização com gerente, 6 pessoas na escala (com login de funcionário) e uma escala publicada na semana que vem. */
  async function cenario() {
    const org = await criarOrganizacao();
    const admin = await criarAdmin(org.id);
    const gerente = com(gerarToken(admin));
    const pessoas: Array<{ id: string; nome: string; api: ReturnType<typeof com> }> = [];
    for (let i = 0; i < 6; i++) {
      const u = await criarFuncionario(org.id, { nome: `Pessoa ${i + 1}` });
      expect((await gerente.put(`/colaboradores/${u.id}`, perfilBase)).status).toBe(204);
      pessoas.push({ id: u.id, nome: u.nome, api: com(gerarToken(u)) });
    }
    const escala = (await gerente.post('/gerar', { tipo: 'SEMANAL', dataInicio: INICIO, dataFim: FIM, nome: 'Semana teste' })).body.escala;
    const publicada = await gerente.post(`/${escala.id}/publicar`, { confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' });
    expect(publicada.status).toBe(200);
    const turnos: TurnoJson[] = publicada.body.turnos;
    return { org, admin, gerente, pessoas, escala, turnos };
  }
  const turnoDe = (turnos: TurnoJson[], id: string, data: string) => turnos.find((t) => t.usuarioId === id && t.data === data)!;
  const atual = async (c: Awaited<ReturnType<typeof cenario>>) => (await c.gerente.get(`/${c.escala.id}`)).body.turnos as TurnoJson[];

  /** Procura (pessoa que trabalha, dia) e outra pessoa de folga no mesmo dia. */
  function acharSubstituicao(turnos: TurnoJson[], pessoas: Array<{ id: string }>) {
    for (const t of turnos.filter((x) => x.tipo === 'TRABALHO')) {
      const folgando = turnos.find((x) => x.data === t.data && x.tipo === 'FOLGA' && x.usuarioId !== t.usuarioId);
      if (folgando && pessoas.some((p) => p.id === t.usuarioId)) return { quem: t.usuarioId, colega: folgando.usuarioId, data: t.data };
    }
    throw new Error('cenário sem substituição possível');
  }

  // ------------------------------------------------------- minha escala

  it('o colaborador vê só a própria escala publicada, e os rascunhos não aparecem', async () => {
    const c = await cenario();
    const eu = c.pessoas[0];
    const r = await eu.api.get(`/minha?inicio=${INICIO}&fim=${FIM}`);
    expect(r.status).toBe(200);
    expect(r.body.turnos).toHaveLength(7);
    expect(r.body.turnos.every((t: TurnoJson) => t.usuarioId === eu.id)).toBe(true);
    expect(r.body.proximoTrabalho).toBeTruthy();
    expect(r.body.proximaFolga).toBeTruthy();
    expect(r.body.colegas.pessoas).toHaveLength(5);
    expect(JSON.stringify(r.body)).not.toMatch(/pinHash|senhaHash/);

    // um rascunho novo não aparece
    await c.gerente.post('/gerar', { tipo: 'SEMANAL', dataInicio: somarDias(INICIO, 14), dataFim: somarDias(INICIO, 20) });
    const depois = await eu.api.get(`/minha?inicio=${somarDias(INICIO, 14)}&fim=${somarDias(INICIO, 20)}`);
    expect(depois.body.turnos).toEqual([]);
  });

  it('colaborador não acessa nada da gestão', async () => {
    const c = await cenario();
    const eu = c.pessoas[0];
    expect((await eu.api.get(`/${c.escala.id}`)).status).toBe(403);
    expect((await eu.api.put(`/${c.escala.id}/turnos`, { usuarioId: eu.id, data: INICIO, tipo: 'FOLGA' })).status).toBe(403);
    expect((await eu.api.post(`/${c.escala.id}/publicar`)).status).toBe(403);
    expect((await eu.api.get('/relatorio?inicio=2026-01-01&fim=2026-01-31')).status).toBe(403);
    expect((await eu.api.get('/trocas')).status).toBe(403);
    expect((await eu.api.post('/trocas/00000000-0000-4000-8000-000000000000/decidir', { aprovar: true })).status).toBe(403);
  });

  it('as notificações da publicação chegam a cada pessoa, e dá para marcar como lidas', async () => {
    const c = await cenario();
    const r = await c.pessoas[0].api.get('/notificacoes');
    expect(r.body.naoLidas).toBe(1);
    expect(r.body.itens[0]).toMatchObject({ tipo: 'escala_publicada', lida: false });
    expect((await c.pessoas[0].api.post('/notificacoes/lidas', {})).status).toBe(204);
    expect((await c.pessoas[0].api.get('/notificacoes')).body.naoLidas).toBe(0);
    // a notificação é só da pessoa
    expect((await c.pessoas[1].api.get('/notificacoes')).body.itens).toHaveLength(1);
  });

  // ------------------------------------------------------------- trocas

  describe('substituição, do pedido à aprovação', () => {
    it('colega aceita, gerente aprova e a escala muda, com histórico e avisos', async () => {
      const c = await cenario();
      const { quem, colega, data } = acharSubstituicao(await atual(c), c.pessoas);
      const eu = c.pessoas.find((p) => p.id === quem)!;
      const outro = c.pessoas.find((p) => p.id === colega)!;

      const pedido = await eu.api.post('/trocas', { tipo: 'SUBSTITUICAO', destinatarioId: colega, dataOrigem: data, motivo: 'Consulta médica' });
      expect(pedido.status).toBe(201);
      expect(pedido.body.status).toBe('AGUARDANDO_COLEGA');
      // o gerente não pode aprovar antes do colega responder
      expect((await c.gerente.post(`/trocas/${pedido.body.id}/decidir`, { aprovar: true })).status).toBe(409);
      // só o colega pode responder
      expect((await eu.api.post(`/trocas/${pedido.body.id}/responder`, { aceitar: true })).status).toBe(403);
      expect((await outro.api.get('/notificacoes')).body.itens.some((n: { tipo: string }) => n.tipo === 'troca_pedido')).toBe(true);

      const aceite = await outro.api.post(`/trocas/${pedido.body.id}/responder`, { aceitar: true });
      expect(aceite.body.status).toBe('AGUARDANDO_APROVACAO');
      expect((await eu.api.get('/notificacoes')).body.itens.some((n: { tipo: string }) => n.tipo === 'troca_aceita')).toBe(true);

      const antes = turnoDe(await atual(c), quem, data);
      const decidido = await c.gerente.post(`/trocas/${pedido.body.id}/decidir`, { aprovar: true, confirmarConflitos: true, motivo: 'Ok' });
      expect(decidido.status).toBe(200);
      expect(decidido.body).toMatchObject({ status: 'APROVADA', decididoPorNome: 'Admin Teste' });

      const turnos = await atual(c);
      expect(turnoDe(turnos, quem, data)).toMatchObject({ tipo: 'FOLGA', origem: 'TROCA' });
      expect(turnoDe(turnos, colega, data)).toMatchObject({ tipo: 'TRABALHO', inicio: antes.inicio, fim: antes.fim, setor: antes.setor, funcao: 'SUBSTITUTO', cobrindoUsuarioId: quem, origem: 'TROCA' });

      const hist = (await c.gerente.get(`/${c.escala.id}/historico`)).body;
      expect(hist.filter((h: { acao: string }) => h.acao === 'troca.aprovada')).toHaveLength(2);
      expect((await eu.api.get('/notificacoes')).body.itens.some((n: { tipo: string }) => n.tipo === 'troca_aprovada')).toBe(true);
      expect((await eu.api.get(`/minha?inicio=${data}&fim=${data}`)).body.turnos[0].tipo).toBe('FOLGA');
    });

    it('colega recusa e nada muda na escala', async () => {
      const c = await cenario();
      const { quem, colega, data } = acharSubstituicao(await atual(c), c.pessoas);
      const pedido = (await c.pessoas.find((p) => p.id === quem)!.api.post('/trocas', { tipo: 'SUBSTITUICAO', destinatarioId: colega, dataOrigem: data, motivo: 'Preciso' })).body;
      const r = await c.pessoas.find((p) => p.id === colega)!.api.post(`/trocas/${pedido.id}/responder`, { aceitar: false });
      expect(r.body.status).toBe('RECUSADA');
      expect(turnoDe(await atual(c), quem, data).tipo).toBe('TRABALHO');
    });

    it('pedido impossível é recusado já na criação', async () => {
      const c = await cenario();
      const turnos = await atual(c);
      const trabalho = turnos.find((t) => t.tipo === 'TRABALHO')!;
      const eu = c.pessoas.find((p) => p.id === trabalho.usuarioId)!;
      const outroTrabalhando = turnos.find((t) => t.data === trabalho.data && t.tipo === 'TRABALHO' && t.usuarioId !== eu.id)!;
      // substituir por alguém que também trabalha no dia
      const r = await eu.api.post('/trocas', { tipo: 'SUBSTITUICAO', destinatarioId: outroTrabalhando.usuarioId, dataOrigem: trabalho.data, motivo: 'Teste' });
      expect(r.status).toBe(400);
      expect(r.body.message).toMatch(/folga/);
      // si mesmo / dia sem escala / sem motivo
      expect((await eu.api.post('/trocas', { tipo: 'TURNO', destinatarioId: eu.id, dataOrigem: trabalho.data, motivo: 'Teste' })).status).toBe(400);
      expect((await eu.api.post('/trocas', { tipo: 'FOLGA', dataOrigem: somarDias(FIM, 30), motivo: 'Teste' })).status).toBe(400);
      expect((await eu.api.post('/trocas', { tipo: 'FOLGA', dataOrigem: trabalho.data, motivo: '' })).status).toBe(422);
    });

    it('quem pediu pode cancelar; ninguém decide pedido encerrado; pedido repetido é barrado', async () => {
      const c = await cenario();
      const turnos = await atual(c);
      const trabalho = turnos.find((t) => t.tipo === 'TRABALHO')!;
      const eu = c.pessoas.find((p) => p.id === trabalho.usuarioId)!;
      const pedido = (await eu.api.post('/trocas', { tipo: 'FOLGA', dataOrigem: trabalho.data, motivo: 'Aniversário' })).body;
      expect(pedido.status).toBe('AGUARDANDO_APROVACAO');
      expect((await eu.api.post('/trocas', { tipo: 'FOLGA', dataOrigem: trabalho.data, motivo: 'Aniversário' })).status).toBe(409);
      const outra = c.pessoas.find((p) => p.id !== eu.id)!;
      expect((await outra.api.post(`/trocas/${pedido.id}/cancelar`)).status).toBe(403);
      expect((await eu.api.post(`/trocas/${pedido.id}/cancelar`)).body.status).toBe('CANCELADA');
      expect((await c.gerente.post(`/trocas/${pedido.id}/decidir`, { aprovar: true })).status).toBe(409);
      expect((await eu.api.get('/minhas-trocas')).body).toHaveLength(1);
      expect((await outra.api.get('/minhas-trocas')).body).toHaveLength(0);
    });
  });

  it('pedido de folga: o gerente aprova (escala muda) ou recusa com motivo', async () => {
    const c = await cenario();
    const turnos = await atual(c);
    const [t1, t2] = turnos.filter((t) => t.tipo === 'TRABALHO' && t.usuarioId === c.pessoas[0].id);
    const eu = c.pessoas[0];
    const p1 = (await eu.api.post('/trocas', { tipo: 'FOLGA', dataOrigem: t1.data, motivo: 'Casamento' })).body;
    const p2 = (await eu.api.post('/trocas', { tipo: 'FOLGA', dataOrigem: t2.data, motivo: 'Passeio' })).body;
    const lista = (await c.gerente.get('/trocas?status=AGUARDANDO_APROVACAO')).body;
    expect(lista).toHaveLength(2);
    expect(lista[0]).toMatchObject({ solicitanteNome: 'Pessoa 1' });
    expect((await c.gerente.post(`/trocas/${p1.id}/decidir`, { aprovar: true, confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' })).body.status).toBe('APROVADA');
    expect(turnoDe(await atual(c), eu.id, t1.data).tipo).toBe('FOLGA');
    const recusada = await c.gerente.post(`/trocas/${p2.id}/decidir`, { aprovar: false, motivo: 'Semana de pico' });
    expect(recusada.body).toMatchObject({ status: 'RECUSADA', decisaoMotivo: 'Semana de pico' });
    expect(turnoDe(await atual(c), eu.id, t2.data).tipo).toBe('TRABALHO');
    expect((await eu.api.get('/notificacoes')).body.itens.some((n: { tipo: string; mensagem: string }) => n.tipo === 'troca_recusada' && /pico/.test(n.mensagem))).toBe(true);
  });

  it('aprovar uma troca que cria conflito grave exige confirmação', async () => {
    const c = await cenario();
    const turnos = await atual(c);
    // a primeira pessoa pede para folgar num dia em que a cobertura já é apertada: sempre há falta de gente com 6 pessoas
    const trabalho = turnos.find((t) => t.tipo === 'TRABALHO' && t.usuarioId === c.pessoas[0].id)!;
    const pedido = (await c.pessoas[0].api.post('/trocas', { tipo: 'FOLGA', dataOrigem: trabalho.data, motivo: 'Preciso' })).body;
    expect(Array.isArray(pedido.conflitos)).toBe(true);
    const sem = await c.gerente.post(`/trocas/${pedido.id}/decidir`, { aprovar: true });
    if (pedido.conflitos.some((x: { gravidade: string }) => x.gravidade === 'ERRO')) {
      expect(sem.status).toBe(409);
      expect(sem.body.details.codigo).toBe('CONFLITOS_NA_TROCA');
      expect((await c.gerente.post(`/trocas/${pedido.id}/decidir`, { aprovar: true, confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' })).status).toBe(200);
    } else {
      expect(sem.status).toBe(200);
    }
  });

  it('o gerente que também é colaborador não aprova o próprio pedido', async () => {
    const c = await cenario();
    await c.gerente.put(`/colaboradores/${c.admin.id}`, perfilBase);
    const nova = (await c.gerente.post('/gerar', { tipo: 'SEMANAL', dataInicio: somarDias(INICIO, 7), dataFim: somarDias(INICIO, 13) })).body.escala;
    await c.gerente.post(`/${nova.id}/publicar`, { confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' });
    const turnos = (await c.gerente.get(`/${nova.id}`)).body.turnos as TurnoJson[];
    const meu = turnos.find((t) => t.usuarioId === c.admin.id && t.tipo === 'TRABALHO')!;
    const pedido = (await c.gerente.post('/trocas', { tipo: 'FOLGA', dataOrigem: meu.data, motivo: 'Quero folgar' })).body;
    expect((await c.gerente.post(`/trocas/${pedido.id}/decidir`, { aprovar: true, confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' })).status).toBe(403);
  });

  it('uma ausência aprovada vira fixa ao gerar a próxima escala daquele período', async () => {
    const c = await cenario();
    const turnos = await atual(c);
    const alvo = turnos.find((t) => t.tipo === 'TRABALHO' && t.usuarioId === c.pessoas[2].id)!;
    const pedido = (await c.pessoas[2].api.post('/trocas', { tipo: 'AUSENCIA', dataOrigem: alvo.data, motivo: 'Atestado médico' })).body;
    await c.gerente.post(`/trocas/${pedido.id}/decidir`, { aprovar: true, confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' });
    expect(turnoDe(await atual(c), c.pessoas[2].id, alvo.data).tipo).toBe('AUSENCIA');
    const rascunho = (await c.gerente.post('/gerar', { tipo: 'SEMANAL', dataInicio: INICIO, dataFim: FIM, nome: 'Outra versão' })).body;
    expect(turnoDe(rascunho.turnos, c.pessoas[2].id, alvo.data).tipo).toBe('AUSENCIA');
  });

  // ------------------------------------------- relatórios e exportação

  it('relatório do período: horas, folgas, cobertura, trocas e filtros', async () => {
    const c = await cenario();
    const turnos = await atual(c);
    const trabalho = turnos.find((t) => t.tipo === 'TRABALHO' && t.usuarioId === c.pessoas[0].id)!;
    const pedido = (await c.pessoas[0].api.post('/trocas', { tipo: 'FOLGA', dataOrigem: trabalho.data, motivo: 'Teste' })).body;
    await c.gerente.post(`/trocas/${pedido.id}/decidir`, { aprovar: false, motivo: 'Não' });

    const r = await c.gerente.get(`/relatorio?inicio=${INICIO}&fim=${FIM}`);
    expect(r.status).toBe(200);
    expect(r.body.periodo.dias).toBe(7);
    expect(r.body.colaboradores).toHaveLength(6);
    expect(r.body.colaboradores[0]).toEqual(expect.objectContaining({ nome: 'Pessoa 1', folgas: 1, horasTrabalhadas: expect.any(Number) }));
    expect(r.body.totais.colaboradores).toBe(6);
    expect(r.body.cobertura.porSetor).toHaveLength(3);
    expect(r.body.cobertura.diasComFalta.length).toBeGreaterThan(0); // 6 pessoas nunca cobrem 2/1/1 por 14h
    expect(r.body.trocas.porStatus).toEqual([{ nome: 'RECUSADA', total: 1 }]);
    expect(r.body.distribuicao.porSetor.length).toBeGreaterThan(0);

    const so = await c.gerente.get(`/relatorio?inicio=${INICIO}&fim=${FIM}&usuarioId=${c.pessoas[1].id}`);
    expect(so.body.colaboradores).toHaveLength(1);
    expect((await c.gerente.get(`/relatorio?inicio=${FIM}&fim=${INICIO}`)).status).toBe(422);
    // período sem escala publicada
    expect((await c.gerente.get(`/relatorio?inicio=2020-01-01&fim=2020-01-07`)).body.colaboradores).toEqual([]);
  });

  it('simulação nunca entra no relatório oficial', async () => {
    const c = await cenario();
    await c.gerente.post('/gerar', { tipo: 'SEMANAL', dataInicio: somarDias(INICIO, 14), dataFim: somarDias(INICIO, 20), simulacao: true });
    const r = await c.gerente.get(`/relatorio?inicio=${somarDias(INICIO, 14)}&fim=${somarDias(INICIO, 20)}`);
    expect(r.body.escalas).toEqual([]);
  });

  it('exporta a escala e o relatório em PDF e Excel', async () => {
    const c = await cenario();
    const baixar = (url: string) => c.gerente.get(url).buffer(true).parse((res, cb) => {
      const partes: Buffer[] = [];
      res.on('data', (p: Buffer) => partes.push(p));
      res.on('end', () => cb(null, Buffer.concat(partes)));
    });
    const pdf = await baixar(`/${c.escala.id}/exportar?formato=pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toMatch(/pdf/);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    const xlsx = await baixar(`/${c.escala.id}/exportar?formato=xlsx`);
    expect(xlsx.headers['content-disposition']).toMatch(/escala-.*\.xlsx/);
    expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    const relPdf = await baixar(`/relatorio/exportar?formato=pdf&inicio=${INICIO}&fim=${FIM}`);
    expect((relPdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    const relXlsx = await baixar(`/relatorio/exportar?formato=xlsx&inicio=${INICIO}&fim=${FIM}`);
    expect((relXlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    expect((await c.gerente.get(`/${c.escala.id}/exportar?formato=doc`)).status).toBe(422);
  });

  // --------------------------------------------------------- simulador

  it('simulador: copia a escala oficial como simulação, altera sem afetar a oficial e compara os cenários', async () => {
    const c = await cenario();
    const sim = (await c.gerente.post(`/${c.escala.id}/duplicar`, { dataInicio: INICIO, simulacao: true, nome: 'E se todos folgarem na terça' })).body;
    expect(sim.escala).toMatchObject({ simulacao: true, status: 'RASCUNHO' });
    const terca = somarDias(INICIO, 1);
    for (const p of c.pessoas) await c.gerente.put(`/${sim.escala.id}/turnos`, { usuarioId: p.id, data: terca, tipo: 'FOLGA' });

    const oficial = await atual(c);
    expect(oficial.filter((t) => t.data === terca && t.tipo === 'TRABALHO').length).toBeGreaterThan(0);

    const comp = (await c.gerente.get(`/${c.escala.id}/comparar?com=${sim.escala.id}`)).body;
    expect(comp.a.escala.simulacao).toBe(false);
    expect(comp.b.escala.simulacao).toBe(true);
    expect(comp.b.horasEmFalta).toBeGreaterThan(comp.a.horasEmFalta);
    expect(comp.b.horasTrabalhadas).toBeLessThan(comp.a.horasTrabalhadas);
    expect(comp.a.porSetor.BALCAO).toEqual(expect.objectContaining({ horasEmFalta: expect.any(Number) }));
    expect((await c.gerente.get(`/${sim.escala.id}/indicadores`)).status).toBe(200);
    // simulação editada não notifica ninguém
    expect((await c.pessoas[0].api.get('/notificacoes')).body.itens.filter((n: { tipo: string }) => n.tipo === 'turno_alterado')).toHaveLength(0);
  });

  it('editar uma escala publicada avisa a pessoa afetada e mantém o histórico', async () => {
    const c = await cenario();
    const turnos = await atual(c);
    const t = turnos.find((x) => x.tipo === 'TRABALHO' && x.usuarioId === c.pessoas[3].id)!;
    await c.gerente.put(`/${c.escala.id}/turnos`, { usuarioId: c.pessoas[3].id, data: t.data, tipo: 'FOLGA', motivo: 'Combinado com o gerente' });
    const avisos = (await c.pessoas[3].api.get('/notificacoes')).body.itens;
    expect(avisos.some((n: { tipo: string; mensagem: string }) => n.tipo === 'turno_alterado' && /Combinado/.test(n.mensagem))).toBe(true);
    expect((await c.gerente.get(`/${c.escala.id}`)).body.escala.status).toBe('PUBLICADA');
  });
});
