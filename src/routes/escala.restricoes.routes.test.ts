import request from 'supertest';
import { createApp } from '../app';
import { EscalaService } from '../services/EscalaService';
import { EscalaCadastroService } from '../services/EscalaCadastroService';
import { resetDb } from '../tests/helpers/db';
import { criarAdmin, criarFuncionario, criarOrganizacao, gerarToken } from '../tests/helpers/factory';
import { diaDaSemana } from '../utils/escalas/tempo';

/** Restrições individuais do cadastro e rodízio de domingos/feriados com histórico (etapas A e C do módulo de escalas). */
describe('/api/escalas — restrições individuais e rodízio', () => {
  const app = createApp();
  beforeEach(resetDb);

  async function contexto() {
    const org = await criarOrganizacao();
    const admin = await criarAdmin(org.id);
    return { org, admin, token: gerarToken(admin) };
  }
  const chamar = (token: string) => ({
    get: (url: string) => request(app).get(`/api/escalas${url}`).set('Authorization', `Bearer ${token}`),
    post: (url: string, corpo: object = {}) => request(app).post(`/api/escalas${url}`).set('Authorization', `Bearer ${token}`).send(corpo),
    put: (url: string, corpo: object) => request(app).put(`/api/escalas${url}`).set('Authorization', `Bearer ${token}`).send(corpo),
  });
  const perfilBase = { cargo: 'Balconista', setorPrincipal: 'BALCAO', setoresExtras: ['WHATSAPP'], modelo: 'SEIS_UM', cargaSemanalMin: 2640, diasTrabalhoSemana: null, horarioHabitual: null, horarioFixo: false, intervaloMin: null, diasFolga: [], podeSubstituirEntrega: false, substitutoAtivo: false, ativo: true, observacoes: null };

  async function equipe(orgId: string, token: string, extra: Record<number, object> = {}) {
    const api = chamar(token);
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) {
      const u = await criarFuncionario(orgId, { nome: `Pessoa ${i + 1}` });
      ids.push(u.id);
      const entrega = i >= 5;
      const corpo = entrega ? { ...perfilBase, cargo: 'Entregador', setorPrincipal: 'ENTREGAS', setoresExtras: [], modelo: 'CINCO_DOIS' } : perfilBase;
      expect((await api.put(`/colaboradores/${u.id}`, { ...corpo, ...(extra[i] ?? {}) })).status).toBe(204);
    }
    return ids;
  }

  it('salva e devolve os campos novos do cadastro (admissão, vínculo, domingo/feriado, indisponibilidade, almoço fixo)', async () => {
    const { org, token } = await contexto();
    const u = await criarFuncionario(org.id, { nome: 'Maria' });
    const api = chamar(token);
    const corpo = {
      ...perfilBase,
      dataAdmissao: '2026-12-10',
      vinculo: 'CLT',
      trabalhaDomingo: false,
      trabalhaFeriado: false,
      indisponibilidades: [{ dias: [1, 3], inicio: '07:00', fim: '09:00', motivo: 'Faculdade' }],
      intervaloInicioFixo: '12:00',
    };
    expect((await api.put(`/colaboradores/${u.id}`, corpo)).status).toBe(204);
    const maria = (await api.get('/colaboradores')).body.find((c: { usuarioId: string }) => c.usuarioId === u.id);
    expect(maria.escala).toMatchObject({ dataAdmissao: '2026-12-10', vinculo: 'CLT', trabalhaDomingo: false, trabalhaFeriado: false, intervaloInicioFixo: '12:00' });
    expect(maria.escala.indisponibilidades).toEqual([{ dias: [1, 3], inicio: '07:00', fim: '09:00', motivo: 'Faculdade' }]);
  });

  it('quem já estava cadastrado continua igual: os campos novos nascem neutros', async () => {
    const { org, token } = await contexto();
    const u = await criarFuncionario(org.id);
    await chamar(token).put(`/colaboradores/${u.id}`, perfilBase);
    const c = (await chamar(token).get('/colaboradores')).body.find((x: { usuarioId: string }) => x.usuarioId === u.id);
    expect(c.escala).toMatchObject({ dataAdmissao: null, vinculo: null, trabalhaDomingo: true, trabalhaFeriado: true, indisponibilidades: [], intervaloInicioFixo: null });
  });

  it('recusa indisponibilidade com fim antes do início e vínculo desconhecido', async () => {
    const { org, token } = await contexto();
    const u = await criarFuncionario(org.id);
    const api = chamar(token);
    expect((await api.put(`/colaboradores/${u.id}`, { ...perfilBase, indisponibilidades: [{ dias: [1], inicio: '10:00', fim: '09:00' }] })).status).toBe(422);
    expect((await api.put(`/colaboradores/${u.id}`, { ...perfilBase, vinculo: 'PIRATA' })).status).toBe(422);
  });

  it('antes da data de admissão a pessoa aparece como ausência e só entra na escala depois', async () => {
    const { org, token } = await contexto();
    const [nova] = await equipe(org.id, token, { 0: { dataAdmissao: '2026-12-10' } });
    const r = await chamar(token).post('/gerar', { tipo: 'SEMANAL', dataInicio: '2026-12-07', dataFim: '2026-12-13' });
    expect(r.status).toBe(201);
    const dela = (r.body.turnos as Array<{ usuarioId: string; data: string; tipo: string; observacao: string | null }>).filter((t) => t.usuarioId === nova);
    for (const data of ['2026-12-07', '2026-12-08', '2026-12-09']) {
      const t = dela.find((x) => x.data === data)!;
      expect(t).toMatchObject({ tipo: 'AUSENCIA', observacao: 'Antes da admissão' });
    }
    expect(dela.some((t) => t.tipo === 'TRABALHO')).toBe(true);
    expect(dela.filter((t) => t.tipo === 'TRABALHO').every((t) => t.data >= '2026-12-10')).toBe(true);
    expect(r.body.conflitos.some((c: { tipo: string }) => c.tipo === 'ANTES_DA_ADMISSAO')).toBe(false);
  });

  it('"não trabalha aos domingos" vale na geração pela API', async () => {
    const { org, token } = await contexto();
    const [sem] = await equipe(org.id, token, { 0: { trabalhaDomingo: false } });
    const r = await chamar(token).post('/gerar', { tipo: 'SEMANAL', dataInicio: '2026-12-07', dataFim: '2026-12-20' });
    const dela = (r.body.turnos as Array<{ usuarioId: string; data: string; tipo: string }>).filter((t) => t.usuarioId === sem && diaDaSemana(t.data) === 0);
    expect(dela).toHaveLength(2);
    expect(dela.every((t) => t.tipo === 'FOLGA')).toBe(true);
  });

  it('o histórico do rodízio conta domingos trabalhados em escalas publicadas, não em simulações nem fora da janela', async () => {
    const { org, token } = await contexto();
    const ids = await equipe(org.id, token);
    const api = chamar(token);
    const config = await EscalaCadastroService.obterConfig(org.id);

    // escala oficial de 07 a 13/12 (domingo 13), publicada
    const oficial = (await api.post('/gerar', { tipo: 'SEMANAL', dataInicio: '2026-12-07', dataFim: '2026-12-13' })).body.escala;
    expect((await api.post(`/${oficial.id}/publicar`, { confirmarConflitos: true, motivo: 'Publicada para o teste do rodízio.' })).status).toBe(200);
    // simulação do mesmo período: não pode contar
    await api.post('/gerar', { tipo: 'SEMANAL', dataInicio: '2026-12-07', dataFim: '2026-12-13', simulacao: true });

    const turnos = (await api.get(`/${oficial.id}`)).body.turnos as Array<{ usuarioId: string; data: string; tipo: string }>;
    const esperado: Record<string, number> = {};
    for (const t of turnos) if (t.data === '2026-12-13' && t.tipo === 'TRABALHO') esperado[t.usuarioId] = 1;
    expect(Object.keys(esperado).length).toBeGreaterThan(0);

    const dezembro14 = await EscalaService.historicoEspeciais(org.id, '2026-12-14', config, new Set(ids));
    expect(dezembro14).toEqual(esperado);

    // janela de 14 dias para trás a partir de 28/12 já não alcança 13/12; com a janela padrão (90) ainda alcança
    expect(await EscalaService.historicoEspeciais(org.id, '2026-12-28', { ...config, rodizioJanelaDias: 14 }, new Set(ids))).toEqual({});
    expect(await EscalaService.historicoEspeciais(org.id, '2026-12-28', config, new Set(ids))).toEqual(esperado);
  });

  it('a janela do rodízio é configurável e recusa valores absurdos', async () => {
    const { token } = await contexto();
    const api = chamar(token);
    const cfg = (await api.get('/config')).body;
    expect((await api.put('/config', { ...cfg, rodizioJanelaDias: 120 })).status).toBe(200);
    expect((await api.get('/config')).body.rodizioJanelaDias).toBe(120);
    expect((await api.put('/config', { ...cfg, rodizioJanelaDias: 3 })).status).toBe(422);
  });
});
