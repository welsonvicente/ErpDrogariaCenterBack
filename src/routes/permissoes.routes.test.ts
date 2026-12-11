import request from 'supertest';
import { createApp } from '../app';
import { AppDataSource } from '../config/data-source';
import { PerfilUsuario, Usuario } from '../models/Usuario';
import { resetDb } from '../tests/helpers/db';
import { criarAdmin, criarFuncionario, criarOrganizacao, gerarToken } from '../tests/helpers/factory';

/**
 * Ferramentas liberadas pessoa a pessoa pelo ADMIN. Antes, ser GERENTE abria tudo; agora o ADMIN pode dizer
 * "este gerente só vê Gastos" ou "este colaborador só vê o Monitor Fiscal".
 */
describe('permissões por ferramenta', () => {
  const app = createApp();

  beforeEach(async () => {
    await resetDb();
  });

  async function cenario() {
    const org = await criarOrganizacao();
    const admin = await criarAdmin(org.id);
    const gerente = await criarFuncionario(org.id, { codigo: 'ger', perfil: PerfilUsuario.GERENTE, pinForte: true });
    const colaborador = await criarFuncionario(org.id, { codigo: 'col', pinForte: true });
    return { org, admin, gerente, colaborador, tokenAdmin: gerarToken(admin), tokenGerente: gerarToken(gerente), tokenColab: gerarToken(colaborador) };
  }
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const definir = (token: string, id: string, modulos: string[] | null) => request(app).put(`/api/usuarios/${id}/permissoes`).set(auth(token)).send({ modulos });
  /** Libera e já marca o PIN forte como definido: o foco aqui é a ferramenta, não o PIN (testado à parte). */
  const liberar = async (token: string, id: string, modulos: string[] | null) => {
    const res = await definir(token, id, modulos);
    await AppDataSource.getRepository(Usuario).update({ id }, { pinForte: true });
    return res;
  };
  const status = async (token: string, caminho: string) => (await request(app).get(caminho).set(auth(token))).status;

  /** Uma rota de leitura de cada ferramenta. */
  const SONDAS: Record<string, string> = {
    GASTOS: '/api/despesas',
    ESTOQUE: '/api/estoque',
    FISCAL: '/api/fiscal/painel',
    CONCILIADOR: '/api/conciliador/sessao',
    AUDITORIA: '/api/auditoria',
    ESCALAS: '/api/escalas/config',
    PONTO: '/api/ponto/config',
  };

  describe('quem define', () => {
    it('só o ADMIN define; gerente e colaborador recebem 403', async () => {
      const { colaborador, gerente, tokenGerente, tokenColab, tokenAdmin } = await cenario();
      expect((await definir(tokenGerente, colaborador.id, ['FISCAL'])).status).toBe(403);
      expect((await definir(tokenColab, gerente.id, ['FISCAL'])).status).toBe(403);
      const ok = await definir(tokenAdmin, colaborador.id, ['FISCAL']);
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ permissoes: ['FISCAL'], modulos: ['FISCAL'] });
      expect(ok.body.pinHash).toBeUndefined();
    });

    it('recusa ferramenta que não existe e não deixa mexer no ADMIN', async () => {
      const { admin, colaborador, tokenAdmin } = await cenario();
      const invalida = await definir(tokenAdmin, colaborador.id, ['FISCAL', 'COISA_INEXISTENTE']);
      expect(invalida.status).toBe(422);
      expect(invalida.body.message).toMatch(/COISA_INEXISTENTE/);
      expect((await definir(tokenAdmin, admin.id, ['GASTOS'])).status).toBe(422);
    });

    it('guarda sem repetição e na ordem do catálogo; null volta ao padrão do papel', async () => {
      const { gerente, tokenAdmin } = await cenario();
      const res = await definir(tokenAdmin, gerente.id, ['FISCAL', 'GASTOS', 'FISCAL']);
      expect(res.body.permissoes).toEqual(['GASTOS', 'FISCAL']);
      const padrao = await definir(tokenAdmin, gerente.id, null);
      expect(padrao.body.permissoes).toBeNull();
      expect(padrao.body.modulos.length).toBeGreaterThan(8); // gerente sem lista = tudo
    });

    it('fica registrado na auditoria', async () => {
      const { colaborador, tokenAdmin } = await cenario();
      await definir(tokenAdmin, colaborador.id, ['FISCAL']);
      const auditoria = await request(app).get('/api/auditoria').set(auth(tokenAdmin));
      expect(JSON.stringify(auditoria.body)).toMatch(/usuario\.permissoes_alteradas/);
    });
  });

  describe('o que cada um enxerga', () => {
    it('gerente sem lista continua vendo tudo, como antes das permissões', async () => {
      const { tokenGerente } = await cenario();
      for (const [modulo, caminho] of Object.entries(SONDAS)) expect([modulo, await status(tokenGerente, caminho)]).toEqual([modulo, 200]);
    });

    it('gerente restrito a Gastos vê só Gastos; o resto dá 403 (o backend barra, não só o menu)', async () => {
      const { gerente, tokenAdmin, tokenGerente } = await cenario();
      await liberar(tokenAdmin, gerente.id, ['GASTOS']);
      for (const [modulo, caminho] of Object.entries(SONDAS)) {
        expect([modulo, await status(tokenGerente, caminho)]).toEqual([modulo, modulo === 'GASTOS' ? 200 : 403]);
      }
    });

    it('colaborador comum com só o Monitor Fiscal vê o fiscal e mais nada', async () => {
      const { colaborador, tokenAdmin, tokenColab } = await cenario();
      expect(await status(tokenColab, SONDAS.FISCAL)).toBe(403); // antes de liberar: nada do painel
      await liberar(tokenAdmin, colaborador.id, ['FISCAL']);
      for (const [modulo, caminho] of Object.entries(SONDAS)) {
        expect([modulo, await status(tokenColab, caminho)]).toEqual([modulo, modulo === 'FISCAL' ? 200 : 403]);
      }
    });

    it('tirar a permissão vale na requisição seguinte, com o mesmo token', async () => {
      const { colaborador, tokenAdmin, tokenColab } = await cenario();
      await liberar(tokenAdmin, colaborador.id, ['ESTOQUE']);
      expect(await status(tokenColab, SONDAS.ESTOQUE)).toBe(200);
      await liberar(tokenAdmin, colaborador.id, []);
      expect(await status(tokenColab, SONDAS.ESTOQUE)).toBe(403);
    });

    it('ações do ADMIN dentro de uma ferramenta continuam só dele (certificado do fiscal)', async () => {
      const { gerente, tokenAdmin, tokenGerente } = await cenario();
      await liberar(tokenAdmin, gerente.id, ['FISCAL']);
      expect(await status(tokenGerente, '/api/fiscal/painel')).toBe(200);
      const trocaConfig = await request(app).put('/api/fiscal/configuracao').set(auth(tokenGerente)).send({});
      expect(trocaConfig.status).toBe(403);
    });

    it('quem só tem Preço de venda usa a busca de produtos do Trier, mas não o Estoque parado', async () => {
      const { colaborador, tokenAdmin, tokenColab } = await cenario();
      await liberar(tokenAdmin, colaborador.id, ['PRECO_VENDA']);
      expect(await status(tokenColab, '/api/estoque/trier/preco-venda')).toBe(200);
      expect(await status(tokenColab, '/api/estoque')).toBe(403);
      expect(await status(tokenColab, '/api/estoque/trier')).toBe(403);
    });

    it('Funcionários: quem não tem a ferramenta lê só a lista enxuta (filtros) e não abre cadastro nenhum', async () => {
      const { gerente, colaborador, tokenAdmin, tokenGerente } = await cenario();
      await liberar(tokenAdmin, gerente.id, ['GASTOS']);

      const enxuta = await request(app).get('/api/usuarios').set(auth(tokenGerente));
      expect(enxuta.status).toBe(200);
      expect(enxuta.body.length).toBeGreaterThan(0);
      expect(Object.keys(enxuta.body[0]).sort()).toEqual(['ativo', 'icone', 'id', 'nome', 'perfil']);
      expect(await status(tokenGerente, `/api/usuarios/${colaborador.id}`)).toBe(403);

      await liberar(tokenAdmin, gerente.id, ['GASTOS', 'FUNCIONARIOS']);
      const completa = await request(app).get('/api/usuarios').set(auth(tokenGerente));
      expect(completa.body[0]).toHaveProperty('codigo');
      expect(await status(tokenGerente, `/api/usuarios/${colaborador.id}`)).toBe(200);
    });

    it('colaborador sem lista continua só lançando o próprio gasto', async () => {
      const { colaborador, tokenColab } = await cenario();
      const lanc = await request(app).get('/api/despesas/minhas').set(auth(tokenColab));
      expect(lanc.status).toBe(200);
      for (const caminho of Object.values(SONDAS)) expect(await status(tokenColab, caminho)).toBe(403);
      expect(colaborador.permissoes ?? null).toBeNull();
    });
  });

  describe('PIN forte', () => {
    it('colaborador que entra por PIN fraco não abre a ferramenta liberada: 428 até definir um PIN forte', async () => {
      const { colaborador, tokenAdmin, tokenColab } = await cenario();
      await definir(tokenAdmin, colaborador.id, ['FISCAL']); // liberar zera o PIN forte
      const res = await request(app).get('/api/fiscal/painel').set(auth(tokenColab));
      expect(res.status).toBe(428);
      expect(res.body.details ?? res.body.detalhes).toMatchObject({ acao: 'DEFINIR_PIN_GESTOR' });

      const definirPin = await request(app).put('/api/perfil/pin-gerente').set(auth(tokenColab)).send({ pinAtual: '1234', novoPin: '654321' });
      expect(definirPin.status).toBe(204);
      expect(await status(tokenColab, '/api/fiscal/painel')).toBe(200);
    });

    it('quem não tem nenhuma ferramenta não pode definir o PIN do painel', async () => {
      const { tokenColab } = await cenario();
      const res = await request(app).put('/api/perfil/pin-gerente').set(auth(tokenColab)).send({ pinAtual: '1234', novoPin: '654321' });
      expect(res.status).toBe(403);
    });

    it('liberar mais uma ferramenta a quem já tem acesso não zera o PIN forte', async () => {
      const { org, colaborador, tokenAdmin } = await cenario();
      await definir(tokenAdmin, colaborador.id, ['FISCAL']);
      await AppDataSource.getRepository(Usuario).update({ id: colaborador.id, organizacaoId: org.id }, { pinForte: true });
      await definir(tokenAdmin, colaborador.id, ['FISCAL', 'ESTOQUE']);
      const depois = await AppDataSource.getRepository(Usuario).findOneByOrFail({ id: colaborador.id });
      expect(depois.pinForte).toBe(true);
    });
  });

  describe('sem escada de privilégio', () => {
    it('quem tem Funcionários mas não Fiscal não mexe na conta de quem tem Fiscal (nem redefine o PIN dela)', async () => {
      const { org, gerente, tokenAdmin, tokenGerente } = await cenario();
      const comFiscal = await criarFuncionario(org.id, { codigo: 'fis' });
      const comGastos = await criarFuncionario(org.id, { codigo: 'gas' });
      await definir(tokenAdmin, comFiscal.id, ['FISCAL']);
      await definir(tokenAdmin, comGastos.id, ['GASTOS']);
      await definir(tokenAdmin, gerente.id, ['FUNCIONARIOS', 'GASTOS']);

      const barrado = await request(app).put(`/api/usuarios/${comFiscal.id}`).set(auth(tokenGerente)).send({ pin: '9999' });
      expect(barrado.status).toBe(403);
      expect(barrado.body.message).toMatch(/ferramentas que você não tem/);
      expect((await request(app).delete(`/api/usuarios/${comFiscal.id}`).set(auth(tokenGerente))).status).toBe(403);

      const liberado = await request(app).put(`/api/usuarios/${comGastos.id}`).set(auth(tokenGerente)).send({ nome: 'Novo nome' });
      expect(liberado.status).toBe(200);
    });

    it('um gerente com Funcionários não consegue dar permissões a si mesmo nem a outros', async () => {
      const { gerente, colaborador, tokenAdmin, tokenGerente } = await cenario();
      await definir(tokenAdmin, gerente.id, ['FUNCIONARIOS']);
      expect((await definir(tokenGerente, gerente.id, ['FISCAL'])).status).toBe(403);
      expect((await definir(tokenGerente, colaborador.id, ['FUNCIONARIOS'])).status).toBe(403);
    });
  });

  describe('o que a sessão devolve', () => {
    it('o login e "meus dados" trazem as ferramentas liberadas', async () => {
      const { org, colaborador, tokenAdmin, tokenColab } = await cenario();
      await definir(tokenAdmin, colaborador.id, ['FISCAL', 'ESTOQUE']);
      await AppDataSource.getRepository(Usuario).update({ id: colaborador.id }, { pinForte: true });

      const eu = await request(app).get('/api/perfil').set(auth(tokenColab));
      expect(eu.body.modulos).toEqual(['ESTOQUE', 'FISCAL']);

      const login = await request(app).post('/api/auth/funcionario-login').send({ organizacaoSlug: org.slug, codigo: 'col', pin: '1234' });
      expect(login.status).toBe(200);
      expect(login.body.usuario.modulos).toEqual(['ESTOQUE', 'FISCAL']);
    });

    it('a lista de pessoas traz o que cada uma tem, para a tela do ADMIN', async () => {
      const { colaborador, gerente, tokenAdmin } = await cenario();
      await definir(tokenAdmin, colaborador.id, ['FISCAL']);
      const lista = await request(app).get('/api/usuarios?incluirInativos=true').set(auth(tokenAdmin));
      const porId = new Map<string, { permissoes: string[] | null; modulos: string[] }>(lista.body.map((u: { id: string; permissoes: string[] | null; modulos: string[] }) => [u.id, u]));
      expect(porId.get(colaborador.id)).toMatchObject({ permissoes: ['FISCAL'], modulos: ['FISCAL'] });
      expect(porId.get(gerente.id)?.permissoes).toBeNull();
    });
  });
});
