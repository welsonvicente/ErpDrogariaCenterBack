import request from 'supertest';
import { createApp } from '../app';
import { resetDb } from '../tests/helpers/db';
import { criarAdmin, criarFuncionario, criarOrganizacao, gerarToken } from '../tests/helpers/factory';

describe('/api/escalas', () => {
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
    del: (url: string) => request(app).delete(`/api/escalas${url}`).set('Authorization', `Bearer ${token}`),
  });

  const perfilBase = { cargo: 'Balconista', setorPrincipal: 'BALCAO', setoresExtras: ['WHATSAPP'], modelo: 'SEIS_UM', cargaSemanalMin: 2640, diasTrabalhoSemana: null, horarioHabitual: null, horarioFixo: false, intervaloMin: null, diasFolga: [], podeSubstituirEntrega: false, substitutoAtivo: false, ativo: true, observacoes: null };

  /** Cria N pessoas já cadastradas na escala (a 1ª e a 2ª entregadoras, as demais balconistas). */
  async function montarEquipe(orgId: string, token: string, balconistas = 5, entregadores = 2) {
    const api = chamar(token);
    const ids: string[] = [];
    for (let i = 0; i < balconistas + entregadores; i++) {
      const u = await criarFuncionario(orgId, { nome: `Pessoa ${i + 1}` });
      ids.push(u.id);
      const entrega = i >= balconistas;
      const r = await api.put(`/colaboradores/${u.id}`, entrega ? { ...perfilBase, cargo: 'Entregador', setorPrincipal: 'ENTREGAS', setoresExtras: [], modelo: 'CINCO_DOIS' } : perfilBase);
      expect(r.status).toBe(204);
    }
    return ids;
  }

  const gerar = (token: string, extra: object = {}) => chamar(token).post('/gerar', { tipo: 'SEMANAL', dataInicio: '2026-12-07', dataFim: '2026-12-13', ...extra });

  // ------------------------------------------------------------------ acesso

  describe('acesso', () => {
    it('exige login', async () => {
      expect((await request(app).get('/api/escalas')).status).toBe(401);
    });

    it('funcionário não acessa a gestão', async () => {
      const org = await criarOrganizacao();
      const func = await criarFuncionario(org.id);
      const r = await chamar(gerarToken(func)).get('/');
      expect(r.status).toBe(403);
    });
  });

  // ------------------------------------------------------------ configuração

  describe('configuração e cadastro', () => {
    it('devolve as regras padrão na primeira consulta e cria os modelos de turno', async () => {
      const { token } = await contexto();
      const cfg = await chamar(token).get('/config');
      expect(cfg.status).toBe(200);
      expect(cfg.body.funcionamento.semana).toEqual([{ inicio: '07:00', fim: '21:00' }]);
      expect(cfg.body.funcionamento.domingo).toHaveLength(2);
      expect(cfg.body.minimos.semana.BALCAO['7']).toBe(2);
      expect(cfg.body.regras.descansoMinimoHoras).toBe(11);
      const modelos = await chamar(token).get('/modelos');
      expect(modelos.body.map((m: { nome: string }) => m.nome)).toEqual(expect.arrayContaining(['Manhã', 'Tarde', 'Domingo integral']));
    });

    it('salva a configuração e recusa valores inválidos', async () => {
      const { token } = await contexto();
      const api = chamar(token);
      const cfg = (await api.get('/config')).body;
      cfg.regras.descansoMinimoHoras = 12;
      expect((await api.put('/config', cfg)).status).toBe(200);
      expect((await api.get('/config')).body.regras.descansoMinimoHoras).toBe(12);
      cfg.funcionamento.semana = [{ inicio: '21:00', fim: '07:00' }];
      expect((await api.put('/config', cfg)).status).toBe(422);
    });

    it('lista todos os usuários ativos e inclui o perfil de escala de quem tem', async () => {
      const { org, token } = await contexto();
      const func = await criarFuncionario(org.id, { nome: 'Ana' });
      await chamar(token).put(`/colaboradores/${func.id}`, perfilBase);
      const lista = (await chamar(token).get('/colaboradores')).body as Array<{ usuarioId: string; escala: unknown }>;
      expect(lista.find((c) => c.usuarioId === func.id)?.escala).toMatchObject({ cargo: 'Balconista', modelo: 'SEIS_UM' });
      expect(lista.some((c) => c.escala === null)).toBe(true); // o admin ainda não está na escala
    });

    it('guarda "pode fazer qualquer horário no domingo ou feriado" no cadastro (padrão: desligado)', async () => {
      const { org, token } = await contexto();
      const func = await criarFuncionario(org.id);
      const api = chamar(token);
      const buscar = async () => ((await api.get('/colaboradores')).body as Array<{ usuarioId: string; escala: { horarioLivreDomingo: boolean } | null }>).find((c) => c.usuarioId === func.id)!.escala!.horarioLivreDomingo;
      await api.put(`/colaboradores/${func.id}`, perfilBase);
      expect(await buscar()).toBe(false);
      expect((await api.put(`/colaboradores/${func.id}`, { ...perfilBase, horarioLivreDomingo: true })).status).toBe(204);
      expect(await buscar()).toBe(true);
      await api.put(`/colaboradores/${func.id}`, { ...perfilBase, horarioLivreDomingo: false });
      expect(await buscar()).toBe(false);
    });

    it('valida o perfil: substituto ativo exige poder substituir; personalizado exige dias', async () => {
      const { org, token } = await contexto();
      const func = await criarFuncionario(org.id);
      const api = chamar(token);
      expect((await api.put(`/colaboradores/${func.id}`, { ...perfilBase, substitutoAtivo: true })).status).toBe(400);
      expect((await api.put(`/colaboradores/${func.id}`, { ...perfilBase, modelo: 'PERSONALIZADO' })).status).toBe(422);
      expect((await api.put(`/colaboradores/${func.id}`, { ...perfilBase, horarioFixo: true })).status).toBe(422);
      expect((await api.put(`/colaboradores/${func.id}`, { ...perfilBase, podeSubstituirEntrega: true, substitutoAtivo: true })).status).toBe(204);
    });

    it('não deixa configurar uma pessoa de outra organização', async () => {
      const { token } = await contexto();
      const outra = await criarOrganizacao();
      const estranho = await criarFuncionario(outra.id);
      expect((await chamar(token).put(`/colaboradores/${estranho.id}`, perfilBase)).status).toBe(404);
    });

    it('CRUD de modelos de turno', async () => {
      const { token } = await contexto();
      const api = chamar(token);
      const criado = await api.post('/modelos', { nome: 'Meio-dia', inicio: '10:00', fim: '18:00', intervaloMin: 60, dias: [1, 2, 3], ativo: true });
      expect(criado.status).toBe(201);
      const alterado = await api.put(`/modelos/${criado.body.id}`, { nome: 'Meio-dia', inicio: '10:00', fim: '19:00', intervaloMin: 60, dias: [], ativo: true });
      expect(alterado.body.fim).toBe('19:00');
      expect((await api.post('/modelos', { nome: 'Ruim', inicio: '18:00', fim: '10:00', intervaloMin: 0, dias: [], ativo: true })).status).toBe(422);
      expect((await api.del(`/modelos/${criado.body.id}`)).status).toBe(204);
    });
  });

  // ------------------------------------------------------------------ gerar

  describe('gerar e consultar', () => {
    it('exige colaboradores cadastrados', async () => {
      const { token } = await contexto();
      const r = await gerar(token);
      expect(r.status).toBe(400);
      expect(r.body.message).toMatch(/colaborador/i);
    });

    it('gera um rascunho com uma linha por pessoa por dia, conflitos e mapa de cobertura', async () => {
      const { org, token } = await contexto();
      const ids = await montarEquipe(org.id, token);
      const r = await gerar(token, { nome: 'Semana 1' });
      expect(r.status).toBe(201);
      expect(r.body.escala).toMatchObject({ nome: 'Semana 1', status: 'RASCUNHO', versao: 1, simulacao: false, dataInicio: '2026-12-07', dataFim: '2026-12-13' });
      expect(r.body.turnos).toHaveLength(ids.length * 7);
      expect(r.body.colaboradores).toHaveLength(ids.length);
      expect(r.body.cobertura).toHaveLength(7);
      expect(r.body.cobertura[0].porSetor.BALCAO).toHaveLength(24);
      expect(r.body.resumoConflitos).toEqual(expect.objectContaining({ erros: expect.any(Number) }));
      const lista = await chamar(token).get('/');
      expect(lista.body).toHaveLength(1);
    });

    it('valida o período', async () => {
      const { org, token } = await contexto();
      await montarEquipe(org.id, token, 2, 1);
      expect((await gerar(token, { dataFim: '2026-12-01' })).status).toBe(422);
      expect((await gerar(token, { dataFim: '2027-03-30' })).status).toBe(422);
      expect((await gerar(token, { dataInicio: '2026-02-30' })).status).toBe(422);
    });

    it('uma escala de outra organização não aparece nem abre', async () => {
      const a = await contexto();
      await montarEquipe(a.org.id, a.token, 2, 1);
      const escala = (await gerar(a.token)).body.escala;
      const b = await contexto();
      expect((await chamar(b.token).get(`/${escala.id}`)).status).toBe(404);
      expect((await chamar(b.token).get('/')).body).toEqual([]);
    });

    it('simulação não leva quem não foi escolhido e só aceita escolha de pessoas em simulação', async () => {
      const { org, token } = await contexto();
      const ids = await montarEquipe(org.id, token, 3, 1);
      expect((await gerar(token, { usuarioIds: [ids[0]] })).status).toBe(400);
      const sim = await gerar(token, { simulacao: true, usuarioIds: [ids[0], ids[3]] });
      expect(sim.status).toBe(201);
      expect(sim.body.escala.simulacao).toBe(true);
      expect(sim.body.colaboradores).toHaveLength(2);
      expect((await chamar(token).get('/?simulacao=false')).body).toHaveLength(0);
      expect((await chamar(token).get('/?simulacao=true')).body).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------- edição

  describe('edição manual', () => {
    it('altera um dia, marca como manual, grava histórico e preserva ao gerar de novo', async () => {
      const { org, token } = await contexto();
      const ids = await montarEquipe(org.id, token);
      const escala = (await gerar(token)).body.escala;
      const api = chamar(token);
      const edit = await api.put(`/${escala.id}/turnos`, { usuarioId: ids[0], data: '2026-12-09', tipo: 'TRABALHO', inicio: '08:00', fim: '14:20', intervaloInicio: '11:00', intervaloFim: '11:20', setor: 'WHATSAPP', motivo: 'Pedido da pessoa' });
      expect(edit.status).toBe(200);
      const t = edit.body.turnos.find((x: { usuarioId: string; data: string }) => x.usuarioId === ids[0] && x.data === '2026-12-09');
      expect(t).toMatchObject({ tipo: 'TRABALHO', inicio: '08:00', fim: '14:20', setor: 'WHATSAPP', origem: 'MANUAL' });
      expect(edit.body.turnos).toHaveLength(ids.length * 7);

      const hist = (await api.get(`/${escala.id}/historico`)).body;
      expect(hist[0]).toMatchObject({ acao: 'turno.editado', usuarioAlvoNome: 'Pessoa 1', motivo: 'Pedido da pessoa', autorNome: 'Admin Teste' });
      expect(hist[0].depois.inicio).toBe('08:00');

      const nova = await api.post(`/${escala.id}/regerar`, { preservarManuais: true });
      expect(nova.status).toBe(200);
      expect(nova.body.turnos.find((x: { usuarioId: string; data: string }) => x.usuarioId === ids[0] && x.data === '2026-12-09')).toMatchObject({ inicio: '08:00', fim: '14:20', origem: 'MANUAL' });
      const zerada = await api.post(`/${escala.id}/regerar`, { preservarManuais: false });
      expect(zerada.body.turnos.every((x: { origem: string }) => x.origem === 'AUTO')).toBe(true);
    });

    it('transformar um dia em folga e validar os dados', async () => {
      const { org, token } = await contexto();
      const ids = await montarEquipe(org.id, token, 3, 1);
      const escala = (await gerar(token)).body.escala;
      const api = chamar(token);
      const folga = await api.put(`/${escala.id}/turnos`, { usuarioId: ids[0], data: '2026-12-10', tipo: 'FOLGA' });
      expect(folga.body.turnos.find((x: { usuarioId: string; data: string }) => x.usuarioId === ids[0] && x.data === '2026-12-10')).toMatchObject({ tipo: 'FOLGA', inicio: null, setor: null });
      expect((await api.put(`/${escala.id}/turnos`, { usuarioId: ids[0], data: '2026-12-10', tipo: 'TRABALHO', inicio: '08:00' })).status).toBe(422); // falta fim e setor
      expect((await api.put(`/${escala.id}/turnos`, { usuarioId: ids[0], data: '2027-01-10', tipo: 'FOLGA' })).status).toBe(400); // fora do período
      expect((await api.put(`/${escala.id}/turnos`, { usuarioId: ids[0], data: '2026-12-10', tipo: 'TRABALHO', inicio: '08:00', fim: '14:00', setor: 'BALCAO', intervaloInicio: '11:00' })).status).toBe(400); // intervalo pela metade
    });

    it('um turno com problema aparece nos conflitos', async () => {
      const { org, token } = await contexto();
      const ids = await montarEquipe(org.id, token, 3, 1);
      const escala = (await gerar(token)).body.escala;
      const r = await chamar(token).put(`/${escala.id}/turnos`, { usuarioId: ids[0], data: '2026-12-09', tipo: 'TRABALHO', inicio: '07:00', fim: '20:00', intervaloInicio: '11:00', intervaloFim: '11:15', setor: 'BALCAO' });
      const tipos = r.body.conflitos.map((c: { tipo: string; usuarioId?: string }) => c.tipo);
      expect(tipos).toEqual(expect.arrayContaining(['EXCESSO_HORAS_DIA', 'INTERVALO_INSUFICIENTE']));
    });
  });

  // ------------------------------------------------------------ publicação

  describe('aprovar e publicar', () => {
    it('mostra o veredito da escala e, publicando com conflito crítico, exige a justificativa', async () => {
      const { org, token } = await contexto();
      await montarEquipe(org.id, token, 2, 1); // equipe pequena: cobertura insuficiente garantida
      const escala = (await gerar(token)).body.escala;
      const api = chamar(token);

      const detalhe = (await api.get(`/${escala.id}`)).body;
      expect(detalhe.veredito.status).toBe('NAO_APROVADA');
      expect(detalhe.veredito.criticos).toBeGreaterThan(0);
      expect(detalhe.veredito.motivos[0]).toMatchObject({ gravidade: 'ERRO' });
      expect(detalhe.veredito.explicacao).toMatch(/impedem|impede/);

      // o 409 já traz o veredito, para a tela explicar por que não foi aprovada
      const bloqueada = await api.post(`/${escala.id}/publicar`, {});
      expect(bloqueada.body.details.veredito.status).toBe('NAO_APROVADA');

      // confirmar sem explicar não basta
      const semMotivo = await api.post(`/${escala.id}/publicar`, { confirmarConflitos: true });
      expect(semMotivo.status).toBe(422);
      expect(semMotivo.body.details).toMatchObject({ codigo: 'JUSTIFICATIVA_OBRIGATORIA' });
      const curta = await api.post(`/${escala.id}/publicar`, { confirmarConflitos: true, motivo: 'ok' });
      expect(curta.status).toBe(422);
      expect((await api.get(`/${escala.id}`)).body.escala.status).toBe('RASCUNHO');

      const ok = await api.post(`/${escala.id}/publicar`, { confirmarConflitos: true, motivo: 'Semana de férias coletivas, equipe reduzida.' });
      expect(ok.status).toBe(200);
      const historico = (await api.get(`/${escala.id}/historico`)).body;
      const publicacao = historico.find((h: { acao: string }) => h.acao === 'escala.publicada');
      expect(publicacao.motivo).toBe('Semana de férias coletivas, equipe reduzida.');
      expect(publicacao.depois.veredito).toBe('NAO_APROVADA');
    });

    it('bloqueia a publicação com conflitos graves, a menos que o gerente confirme', async () => {
      const { org, token } = await contexto();
      await montarEquipe(org.id, token, 2, 1); // equipe pequena: cobertura insuficiente garantida
      const escala = (await gerar(token)).body.escala;
      const api = chamar(token);
      const bloqueada = await api.post(`/${escala.id}/publicar`, {});
      expect(bloqueada.status).toBe(409);
      expect(bloqueada.body.details).toMatchObject({ codigo: 'CONFLITOS_NA_PUBLICACAO' });
      expect(bloqueada.body.details.conflitos.length).toBeGreaterThan(0);
      expect((await api.get(`/${escala.id}`)).body.escala.status).toBe('RASCUNHO');

      const ok = await api.post(`/${escala.id}/publicar`, { confirmarConflitos: true, motivo: 'Equipe reduzida na semana' });
      expect(ok.status).toBe(200);
      expect(ok.body.escala).toMatchObject({ status: 'PUBLICADA', versao: 1, publicadaPorNome: 'Admin Teste', publicadaComConflitos: true });

      const versoes = (await api.get(`/${escala.id}/versoes`)).body;
      expect(versoes).toHaveLength(1);
      expect(versoes[0]).toMatchObject({ versao: 1, motivo: 'Equipe reduzida na semana' });
      const hist = (await api.get(`/${escala.id}/historico`)).body.map((h: { acao: string }) => h.acao);
      expect(hist).toContain('escala.publicada');
    });

    it('depois de publicada não pode ser gerada de novo, publicada de novo nem excluída; arquiva e exclui', async () => {
      const { org, token } = await contexto();
      await montarEquipe(org.id, token, 2, 1);
      const escala = (await gerar(token)).body.escala;
      const api = chamar(token);
      await api.post(`/${escala.id}/publicar`, { confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' });
      expect((await api.post(`/${escala.id}/regerar`, {})).status).toBe(409);
      expect((await api.post(`/${escala.id}/publicar`, { confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' })).status).toBe(409);
      expect((await api.del(`/${escala.id}`)).status).toBe(409);
      expect((await api.post(`/${escala.id}/arquivar`)).body.escala.status).toBe('ARQUIVADA');
      expect((await api.del(`/${escala.id}`)).status).toBe(204);
    });

    it('publicar uma nova escala no mesmo período arquiva a anterior', async () => {
      const { org, token } = await contexto();
      await montarEquipe(org.id, token, 2, 1);
      const api = chamar(token);
      const a = (await gerar(token, { nome: 'Escala A' })).body.escala;
      await api.post(`/${a.id}/publicar`, { confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' });
      const b = (await gerar(token, { nome: 'Escala B' })).body.escala;
      await api.post(`/${b.id}/publicar`, { confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' });
      expect((await api.get(`/${a.id}`)).body.escala.status).toBe('ARQUIVADA');
      expect((await api.get(`/${b.id}`)).body.escala.status).toBe('PUBLICADA');
    });

    it('simulação não pode ser aprovada nem publicada', async () => {
      const { org, token } = await contexto();
      await montarEquipe(org.id, token, 2, 1);
      const sim = (await gerar(token, { simulacao: true })).body.escala;
      expect((await chamar(token).post(`/${sim.id}/aprovar`)).status).toBe(409);
      expect((await chamar(token).post(`/${sim.id}/publicar`, { confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' })).status).toBe(409);
    });

    it('aprovar muda o status e editar depois volta para rascunho', async () => {
      const { org, token } = await contexto();
      const ids = await montarEquipe(org.id, token, 2, 1);
      const escala = (await gerar(token)).body.escala;
      const api = chamar(token);
      expect((await api.post(`/${escala.id}/aprovar`)).body.escala).toMatchObject({ status: 'APROVADA', aprovadaPorNome: 'Admin Teste' });
      await api.put(`/${escala.id}/turnos`, { usuarioId: ids[0], data: '2026-12-08', tipo: 'FOLGA' });
      expect((await api.get(`/${escala.id}`)).body.escala.status).toBe('RASCUNHO');
    });
  });

  // -------------------------------------------------------------- duplicar

  describe('duplicar', () => {
    it('copia o desenho para outro período como rascunho oficial (também a partir de uma simulação)', async () => {
      const { org, token } = await contexto();
      const ids = await montarEquipe(org.id, token, 2, 1);
      const api = chamar(token);
      const sim = (await gerar(token, { simulacao: true })).body;
      const copia = await api.post(`/${sim.escala.id}/duplicar`, { dataInicio: '2026-12-14' });
      expect(copia.status).toBe(201);
      expect(copia.body.escala).toMatchObject({ simulacao: false, status: 'RASCUNHO', dataInicio: '2026-12-14', dataFim: '2026-12-20' });
      expect(copia.body.turnos).toHaveLength(ids.length * 7);
      const longa = await api.post(`/${sim.escala.id}/duplicar`, { dataInicio: '2026-12-14', dataFim: '2026-12-27' });
      expect(longa.body.turnos).toHaveLength(ids.length * 14);
    });
  });

  // ----------------------------------------------------------- auditoria

  // ------------------------------------------- modelo, status e recado do colaborador

  describe('modelo de escala, status e recado', () => {
    it('guarda o modelo padrão da loja nas regras', async () => {
      const { token } = await contexto();
      const api = chamar(token);
      const cfg = (await api.get('/config')).body;
      expect(cfg.modeloPadrao).toBe('SEIS_UM');
      cfg.modeloPadrao = 'CINCO_DOIS';
      expect((await api.put('/config', cfg)).status).toBe(200);
      expect((await api.get('/config')).body.modeloPadrao).toBe('CINCO_DOIS');
      cfg.modeloPadrao = 'QUALQUER';
      expect((await api.put('/config', cfg)).status).toBe(422);
    });

    it('gerar com um modelo vale para todos, fica na escala e avisa o que não cabe nas regras trabalhistas', async () => {
      const { org, token } = await contexto();
      await montarEquipe(org.id, token, 4, 1);
      const r = await gerar(token, { modelo: 'DOZE_TRINTA_SEIS' });
      expect(r.status).toBe(201);
      expect(r.body.escala.modeloForcado).toBe('DOZE_TRINTA_SEIS');
      const avisos = r.body.conflitos.filter((c: { tipo: string }) => c.tipo === 'MODELO_TRABALHISTA');
      expect(avisos).toHaveLength(5);
      expect(avisos[0].gravidade).toBe('AVISO');
      expect(avisos[0].mensagem).toMatch(/12x36/);
      // outro modelo que não existe é recusado
      expect((await gerar(token, { modelo: 'PERSONALIZADO' })).status).toBe(422);
    });

    it('5x2 com 44h por semana passa de 8h por dia e pede acordo de compensação; 6x1 com 44h não avisa', async () => {
      const { org, token } = await contexto();
      await montarEquipe(org.id, token, 3, 1);
      const cinco = await gerar(token, { modelo: 'CINCO_DOIS' });
      const avisos = cinco.body.conflitos.filter((c: { tipo: string }) => c.tipo === 'MODELO_TRABALHISTA');
      expect(avisos.length).toBeGreaterThan(0);
      expect(avisos[0].mensagem).toMatch(/compensação/);
      const seis = await gerar(token, { modelo: 'SEIS_UM', dataInicio: '2026-12-14', dataFim: '2026-12-20' });
      expect(seis.body.conflitos.filter((c: { tipo: string; mensagem: string }) => c.tipo === 'MODELO_TRABALHISTA' && /compensação/.test(c.mensagem))).toHaveLength(0);
    });

    it('quem está de férias, afastado ou com atestado sai do gerador; o recado avisa a pessoa', async () => {
      const { org, token } = await contexto();
      const api = chamar(token);
      const ids = await montarEquipe(org.id, token, 3, 1);
      const ferias = await api.put('/colaboradores/' + ids[0], { ...perfilBase, status: 'FERIAS', recado: 'Suas férias foram aprovadas de 07 a 20/12.' });
      expect(ferias.status).toBe(204);
      const lista = (await api.get('/colaboradores')).body.find((c: { usuarioId: string }) => c.usuarioId === ids[0]);
      expect(lista.escala.status).toBe('FERIAS');
      expect(lista.escala.recado).toMatch(/férias/);
      const r = await gerar(token);
      expect(r.body.turnos.some((t: { usuarioId: string }) => t.usuarioId === ids[0])).toBe(false);
      expect((await api.put('/colaboradores/' + ids[0], { ...perfilBase, status: 'QUALQUER' })).status).toBe(422);
    });
  });

  describe('ausências por período e retirada de função', () => {
    type T = { usuarioId: string; data: string; tipo: string; setor: string | null; origem: string };

    it('registra férias, refaz o rascunho sem a pessoa nesses dias e avisa a pessoa; remover volta a escalá-la', async () => {
      const { org, token } = await contexto();
      const api = chamar(token);
      const ids = await montarEquipe(org.id, token, 5, 2);
      const escala = (await gerar(token)).body.escala;
      const antes = (await api.get('/' + escala.id)).body.turnos as T[];
      expect(antes.filter((t) => t.usuarioId === ids[0] && t.tipo === 'TRABALHO').length).toBeGreaterThan(0);

      const r = await api.post('/ausencias', { usuarioId: ids[0], tipo: 'FERIAS', dataInicio: '2026-12-08', dataFim: '2026-12-11' });
      expect(r.status).toBe(201);
      expect(r.body.reorganizadas.map((e: { id: string }) => e.id)).toEqual([escala.id]);
      expect(r.body.publicadasAfetadas).toEqual([]);

      const depois = (await api.get('/' + escala.id)).body.turnos as T[];
      const dele = depois.filter((t) => t.usuarioId === ids[0] && t.data >= '2026-12-08' && t.data <= '2026-12-11');
      expect(dele).toHaveLength(4);
      expect(dele.every((t) => t.tipo === 'AUSENCIA')).toBe(true);
      // o resto da equipe segue escalado: os dias de férias não ficam vazios
      expect(depois.filter((t) => t.data === '2026-12-09' && t.tipo === 'TRABALHO').length).toBeGreaterThan(2);

      // sobreposição é recusada
      expect((await api.post('/ausencias', { usuarioId: ids[0], dataInicio: '2026-12-10', dataFim: '2026-12-12' })).status).toBe(409);
      expect((await api.post('/ausencias', { usuarioId: ids[0], dataInicio: '2026-12-12', dataFim: '2026-12-10' })).status).toBe(422);

      const lista = (await api.get('/ausencias')).body;
      expect(lista).toHaveLength(1);
      const rem = await api.del('/ausencias/' + lista[0].id);
      expect(rem.status).toBe(200);
      const volta = (await api.get('/' + escala.id)).body.turnos as T[];
      expect(volta.filter((t) => t.usuarioId === ids[0] && t.tipo === 'AUSENCIA')).toHaveLength(0);
    });

    it('escala publicada não é mexida: só é listada como afetada', async () => {
      const { org, token } = await contexto();
      const api = chamar(token);
      const ids = await montarEquipe(org.id, token, 5, 2);
      const escala = (await gerar(token)).body.escala;
      await api.post('/' + escala.id + '/publicar', { confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' });
      const r = await api.post('/ausencias', { usuarioId: ids[0], dataInicio: '2026-12-08', dataFim: '2026-12-09' });
      expect(r.status).toBe(201);
      expect(r.body.reorganizadas).toEqual([]);
      expect(r.body.publicadasAfetadas.map((e: { id: string }) => e.id)).toEqual([escala.id]);
      const turnos = (await api.get('/' + escala.id)).body.turnos as T[];
      expect(turnos.filter((t) => t.usuarioId === ids[0] && t.tipo === 'AUSENCIA')).toHaveLength(0);
      // a próxima escala gerada já nasce respeitando as férias
      const nova = await gerar(token, { dataInicio: '2026-12-07', dataFim: '2026-12-13', nome: 'Nova' });
      const dele = (nova.body.turnos as T[]).filter((t) => t.usuarioId === ids[0] && (t.data === '2026-12-08' || t.data === '2026-12-09'));
      expect(dele.every((t) => t.tipo === 'AUSENCIA')).toBe(true);
    });

    it('tirar a função só naquele dia passa a pessoa para a outra função; sem outra, vira folga; sempre tira do cadastro', async () => {
      const { org, token } = await contexto();
      const api = chamar(token);
      const ids = await montarEquipe(org.id, token, 5, 2);
      const escala = (await gerar(token)).body.escala;
      const turnos = (await api.get('/' + escala.id)).body.turnos as T[];
      // uma balconista (Balcão + WhatsApp) trabalhando no balcão em algum dia
      const alvo = turnos.find((t) => ids.slice(0, 5).includes(t.usuarioId) && t.tipo === 'TRABALHO' && t.setor === 'BALCAO')!;
      const r = await api.post('/' + escala.id + '/remover-funcao', { usuarioId: alvo.usuarioId, data: alvo.data, setor: 'BALCAO', escopo: 'DIA' });
      expect(r.status).toBe(200);
      const dia = (r.body.detalhe.turnos as T[]).find((t) => t.usuarioId === alvo.usuarioId && t.data === alvo.data)!;
      expect(dia.setor).toBe('WHATSAPP');
      expect(dia.origem).toBe('MANUAL');
      expect(r.body.avisos.join(' ')).toMatch(/passou para WhatsApp/);
      // a pessoa não está mais no balcão nesse dia: repetir é recusado
      expect((await api.post('/' + escala.id + '/remover-funcao', { usuarioId: alvo.usuarioId, data: alvo.data, setor: 'BALCAO', escopo: 'DIA' })).status).toBe(400);

      // entregador só tem uma função: no dia vira folga; "sempre" é recusado (é a única)
      const ent = (r.body.detalhe.turnos as T[]).find((t) => t.usuarioId === ids[5] && t.tipo === 'TRABALHO' && t.setor === 'ENTREGAS')!;
      const folga = await api.post('/' + escala.id + '/remover-funcao', { usuarioId: ent.usuarioId, data: ent.data, setor: 'ENTREGAS', escopo: 'DIA' });
      expect(folga.status).toBe(200);
      expect((folga.body.detalhe.turnos as T[]).find((t) => t.usuarioId === ent.usuarioId && t.data === ent.data)!.tipo).toBe('FOLGA');
      expect((await api.post('/' + escala.id + '/remover-funcao', { usuarioId: ent.usuarioId, data: ent.data, setor: 'ENTREGAS', escopo: 'SEMPRE' })).status).toBe(400);

      // sempre: o WhatsApp sai do cadastro da balconista e ela nunca mais é escalada lá
      const sempre = await api.post('/' + escala.id + '/remover-funcao', { usuarioId: alvo.usuarioId, data: alvo.data, setor: 'WHATSAPP', escopo: 'SEMPRE' });
      expect(sempre.status).toBe(200);
      const cad = (await api.get('/colaboradores')).body.find((c: { usuarioId: string }) => c.usuarioId === alvo.usuarioId);
      expect(cad.escala.setoresExtras).toEqual([]);
      expect((sempre.body.detalhe.turnos as T[]).filter((t) => t.usuarioId === alvo.usuarioId && t.setor === 'WHATSAPP')).toHaveLength(0);
    });
  });

  describe('renomear e excluir', () => {
    it('renomeia só o nome (turnos intactos), registra no histórico e valida o nome', async () => {
      const { org, token } = await contexto();
      const api = chamar(token);
      await montarEquipe(org.id, token, 3, 1);
      const escala = (await gerar(token)).body.escala;
      const antes = (await api.get('/' + escala.id)).body.turnos;
      const r = await request(app).patch('/api/escalas/' + escala.id).set('Authorization', 'Bearer ' + token).send({ nome: '  Semana de Natal  ' });
      expect(r.status).toBe(200);
      expect(r.body.nome).toBe('Semana de Natal');
      const depois = (await api.get('/' + escala.id)).body;
      expect(depois.escala.nome).toBe('Semana de Natal');
      expect(depois.turnos).toEqual(antes);
      expect((await request(app).patch('/api/escalas/' + escala.id).set('Authorization', 'Bearer ' + token).send({ nome: 'a' })).status).toBe(422);
      expect((await request(app).patch('/api/escalas/' + escala.id).set('Authorization', 'Bearer ' + token).send({})).status).toBe(422);
    });

    it('exclui um rascunho; publicada só depois de arquivada', async () => {
      const { org, token } = await contexto();
      const api = chamar(token);
      await montarEquipe(org.id, token, 3, 1);
      const rascunho = (await gerar(token)).body.escala;
      expect((await api.del('/' + rascunho.id)).status).toBe(204);
      expect((await api.get('/' + rascunho.id)).status).toBe(404);

      const publicada = (await gerar(token)).body.escala;
      await api.post('/' + publicada.id + '/publicar', { confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' });
      expect((await api.del('/' + publicada.id)).status).toBe(409);
      expect((await api.post('/' + publicada.id + '/arquivar')).status).toBe(200);
      expect((await api.del('/' + publicada.id)).status).toBe(204);
    });
  });

  describe('loja fechada num dia', () => {
    type T = { usuarioId: string; data: string; tipo: string; observacao: string | null };

    it('fecha o dia, refaz o rascunho (todos de folga, sem conflito de cobertura) e reabrir volta a escalar', async () => {
      const { org, token } = await contexto();
      const api = chamar(token);
      await montarEquipe(org.id, token, 6, 2);
      const escala = (await gerar(token)).body.escala;
      const antes = (await api.get('/' + escala.id)).body.turnos as T[];
      expect(antes.filter((t) => t.data === '2026-12-09' && t.tipo === 'TRABALHO').length).toBeGreaterThan(3);

      const r = await api.post('/dias-fechados', { data: '2026-12-09', motivo: 'Inventário' });
      expect(r.status).toBe(200);
      expect(r.body.reorganizadas.map((e: { id: string }) => e.id)).toEqual([escala.id]);

      const det = (await api.get('/' + escala.id)).body;
      const doDia = (det.turnos as T[]).filter((t) => t.data === '2026-12-09');
      expect(doDia).toHaveLength(8);
      expect(doDia.every((t) => t.tipo === 'FOLGA' && t.observacao === 'Loja fechada neste dia.')).toBe(true);
      expect(det.config.diasFechados).toEqual([{ data: '2026-12-09', motivo: 'Inventário' }]);
      expect((det.conflitos as Array<{ data?: string; tipo: string }>).filter((c) => c.data === '2026-12-09' && c.tipo.includes('COBERTURA'))).toEqual([]);

      // salvar as regras não apaga os dias fechados
      const cfg = (await api.get('/config')).body;
      expect((await api.put('/config', cfg)).status).toBe(200);
      expect((await api.get('/config')).body.diasFechados).toHaveLength(1);

      const volta = await api.del('/dias-fechados/2026-12-09');
      expect(volta.status).toBe(200);
      const depois = (await api.get('/' + escala.id)).body.turnos as T[];
      expect(depois.filter((t) => t.data === '2026-12-09' && t.tipo === 'TRABALHO').length).toBeGreaterThan(3);
      expect((await api.get('/config')).body.diasFechados).toEqual([]);
      expect((await api.del('/dias-fechados/2026-12-09')).status).toBe(404);
    });

    it('numa escala já publicada, quem trabalhava no dia passa para folga e é avisado; o resto não muda', async () => {
      const { org, token } = await contexto();
      const api = chamar(token);
      await montarEquipe(org.id, token, 6, 2);
      const escala = (await gerar(token)).body.escala;
      await api.post('/' + escala.id + '/publicar', { confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' });
      const antes = (await api.get('/' + escala.id)).body.turnos as T[];
      const trabalhavam = antes.filter((t) => t.data === '2026-12-10' && t.tipo === 'TRABALHO');
      const outroDia = antes.filter((t) => t.data === '2026-12-11');

      const r = await api.post('/dias-fechados', { data: '2026-12-10' });
      expect(r.status).toBe(200);
      expect(r.body.reorganizadas).toEqual([]);
      expect(r.body.publicadasAjustadas).toEqual([expect.objectContaining({ id: escala.id, pessoas: trabalhavam.length })]);

      const depois = (await api.get('/' + escala.id)).body.turnos as T[];
      expect(depois.filter((t) => t.data === '2026-12-10' && t.tipo === 'TRABALHO')).toEqual([]);
      expect(depois.filter((t) => t.data === '2026-12-11')).toEqual(outroDia);
    });

    it('valida a data e é só da gestão', async () => {
      const { org, token } = await contexto();
      expect((await chamar(token).post('/dias-fechados', { data: '2026-02-30' })).status).toBe(422);
      expect((await chamar(token).post('/dias-fechados', {})).status).toBe(422);
      const func = await criarFuncionario(org.id);
      expect((await chamar(gerarToken(func)).post('/dias-fechados', { data: '2026-12-09' })).status).toBe(403);
    });
  });

  describe('a equipe dá conta?', () => {
    it('diz que não dá com uma equipe pequena, e dá com folga numa grande', async () => {
      const { org, token } = await contexto();
      const api = chamar(token);
      await montarEquipe(org.id, token, 2, 1);
      const pequena = await api.get('/capacidade?inicio=2026-12-07&fim=2026-12-13');
      expect(pequena.status).toBe(200);
      expect(pequena.body.veredicto).toBe('INSUFICIENTE');
      expect(pequena.body.faltaMin).toBeGreaterThan(0);
      expect(pequena.body.setores).toHaveLength(3);

      await montarEquipe(org.id, token, 8, 4);
      const grande = await api.get('/capacidade?inicio=2026-12-07&fim=2026-12-13');
      expect(grande.body.veredicto).toBe('FOLGADA');
      expect(grande.body.pessoasQueFaltam).toBe(0);
    });

    it('desconta as férias cadastradas e respeita o modelo escolhido', async () => {
      const { org, token } = await contexto();
      const api = chamar(token);
      const ids = await montarEquipe(org.id, token, 4, 2);
      const base = (await api.get('/capacidade?inicio=2026-12-07&fim=2026-12-13')).body;
      await api.post('/ausencias', { usuarioId: ids[0], tipo: 'FERIAS', dataInicio: '2026-12-07', dataFim: '2026-12-13' });
      const comFerias = (await api.get('/capacidade?inicio=2026-12-07&fim=2026-12-13')).body;
      expect(comFerias.capacidadeMin).toBe(base.capacidadeMin - 44 * 60);
      expect(comFerias.observacoes.join(' ')).toMatch(/férias|ausência/);
      const cincoDois = (await api.get('/capacidade?inicio=2026-12-07&fim=2026-12-13&modelo=CINCO_DOIS')).body;
      expect(cincoDois.capacidadeMin).toBeLessThan(comFerias.capacidadeMin); // 5x2 usa a carga de 42h
    });

    it('valida o período e é só da gestão', async () => {
      const { org, token } = await contexto();
      expect((await chamar(token).get('/capacidade?inicio=2026-12-13&fim=2026-12-07')).status).toBe(422);
      expect((await chamar(token).get('/capacidade')).status).toBe(422);
      const func = await criarFuncionario(org.id);
      expect((await chamar(gerarToken(func)).get('/capacidade?inicio=2026-12-07&fim=2026-12-13')).status).toBe(403);
    });
  });

  it('registra na auditoria quem publicou', async () => {
    const { org, token } = await contexto();
    await montarEquipe(org.id, token, 2, 1);
    const escala = (await gerar(token)).body.escala;
    await chamar(token).post(`/${escala.id}/publicar`, { confirmarConflitos: true, motivo: 'Justificativa de teste para publicar.' });
    const auditoria = await request(app).get('/api/auditoria').set('Authorization', `Bearer ${token}`);
    expect(JSON.stringify(auditoria.body)).toContain('escala.publicada');
  });
});
