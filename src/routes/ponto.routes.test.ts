import request from 'supertest';
import { AppDataSource } from '../config/data-source';
import { createApp } from '../app';
import { _resetPontoRateLimit } from '../middlewares/terminalMiddleware';
import { resetDb } from '../tests/helpers/db';
import { criarAdmin, criarFuncionario, criarOrganizacao, gerarToken } from '../tests/helpers/factory';
import { CelularFalso } from '../tests/helpers/webauthnFalso';

const ORIGEM = 'http://localhost:5173';

/** Número pseudo-aleatório repetível (mulberry32): o mesmo "rosto" sai igual em toda execução. */
function aleatorio(semente: number) {
  let a = semente;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/** O "rosto" base de uma pessoa: 128 números. Pessoas diferentes ficam bem longe umas das outras. */
const rostoBase = (pessoa: number) => {
  const r = aleatorio(pessoa * 7919);
  return Array.from({ length: 128 }, () => (r() - 0.5) * 0.6);
};
/** Uma leitura da mesma pessoa: o rosto base com um pouco de ruído (como duas fotos diferentes). */
const leitura = (pessoa: number, n: number, ruido = 0.01) => {
  const r = aleatorio(pessoa * 104729 + n);
  return rostoBase(pessoa).map((v) => v + (r() - 0.5) * 2 * ruido);
};
const amostras = (pessoa: number) => [1, 2, 3, 4].map((n) => leitura(pessoa, n));

/** Um JPEG mínimo válido (cabeçalho FFD8FF) com o tamanho que a validação exige. */
const FOTO = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300, 7)]).toString('base64')}`;

describe('/api/ponto', () => {
  const app = createApp();
  beforeEach(async () => {
    await resetDb();
    await _resetPontoRateLimit();
  });

  async function cenario() {
    const org = await criarOrganizacao();
    const admin = await criarAdmin(org.id);
    const token = gerarToken(admin);
    const maria = await criarFuncionario(org.id, { nome: 'Maria Teste' });
    const joao = await criarFuncionario(org.id, { nome: 'João Teste' });
    return { org, admin, token, maria, joao };
  }

  const gestao = (token: string) => ({
    get: (url: string) => request(app).get(`/api/ponto${url}`).set('Authorization', `Bearer ${token}`).set('Origin', ORIGEM),
    post: (url: string, corpo?: object) => request(app).post(`/api/ponto${url}`).set('Authorization', `Bearer ${token}`).set('Origin', ORIGEM).send(corpo ?? {}),
    put: (url: string, corpo: object) => request(app).put(`/api/ponto${url}`).set('Authorization', `Bearer ${token}`).set('Origin', ORIGEM).send(corpo),
    patch: (url: string, corpo: object) => request(app).patch(`/api/ponto${url}`).set('Authorization', `Bearer ${token}`).set('Origin', ORIGEM).send(corpo),
    del: (url: string) => request(app).delete(`/api/ponto${url}`).set('Authorization', `Bearer ${token}`).set('Origin', ORIGEM),
  });
  const aparelho = (tokenAparelho: string) => ({
    get: (url: string) => request(app).get(`/api/ponto/terminal${url}`).set('x-terminal-token', tokenAparelho).set('Origin', ORIGEM),
    post: (url: string, corpo?: object) => request(app).post(`/api/ponto/terminal${url}`).set('x-terminal-token', tokenAparelho).set('Origin', ORIGEM).send(corpo ?? {}),
  });

  /** Prepara uma pessoa de rosto já cadastrado e um aparelho autorizado; sem intervalo mínimo entre batidas. */
  async function pessoaComRosto(c: Awaited<ReturnType<typeof cenario>>, usuarioId: string, pessoa: number) {
    const g = gestao(c.token);
    await g.put('/config', { exigirFoto: true, exigirProvaDeVida: true, exigirLocal: false, latitude: null, longitude: null, raioMetros: 150, limiteRosto: 0.5, intervaloMinimoSegundos: 0, fusoHorario: 'America/Recife' });
    expect((await g.put(`/colaboradores/${usuarioId}`, { metodo: 'FACIAL', ativo: true, consentimento: true })).status).toBe(204);
    const cadastro = await g.post(`/colaboradores/${usuarioId}/rosto`, { amostras: amostras(pessoa) });
    expect(cadastro.status).toBe(204);
  }
  async function novoAparelho(token: string, nome = 'Balcão') {
    const res = await gestao(token).post('/terminais', { nome });
    expect(res.status).toBe(201);
    return res.body.token as string;
  }
  /** Toca no nome e bate o ponto com o rosto indicado. */
  async function bater(tokenAparelho: string, usuarioId: string, rosto: number[] | null, extra: Record<string, unknown> = {}) {
    const a = aparelho(tokenAparelho);
    const inicio = await a.post('/iniciar', { usuarioId });
    expect(inicio.status).toBe(200);
    return a.post('/bater', { desafioId: inicio.body.desafioId, descritor: rosto ?? undefined, provaFeita: inicio.body.prova, foto: FOTO, ...extra });
  }

  // ------------------------------------------------------------------ acesso

  it('só gestão mexe no ponto; o aparelho só entra com token válido', async () => {
    const c = await cenario();
    const funcionario = gerarToken(c.maria);
    expect((await gestao(funcionario).get('/colaboradores')).status).toBe(403);
    expect((await request(app).get('/api/ponto/colaboradores')).status).toBe(401);
    expect((await request(app).get('/api/ponto/terminal/situacao')).status).toBe(401);
    expect((await aparelho('token-inventado').get('/situacao')).status).toBe(401);
  });

  it('configuração: valores padrão, salvar e validar', async () => {
    const c = await cenario();
    const g = gestao(c.token);
    const padrao = await g.get('/config');
    expect(padrao.body).toMatchObject({ exigirFoto: true, exigirProvaDeVida: true, exigirLocal: false, raioMetros: 150, limiteRosto: 0.5, fusoHorario: 'America/Recife' });
    const base = { exigirFoto: true, exigirProvaDeVida: true, exigirLocal: true, latitude: -8.05, longitude: -34.9, raioMetros: 200, limiteRosto: 0.45, intervaloMinimoSegundos: 30, fusoHorario: 'America/Recife' };
    expect((await g.put('/config', base)).body).toMatchObject({ exigirLocal: true, latitude: -8.05, raioMetros: 200, limiteRosto: 0.45 });
    expect((await g.put('/config', { ...base, latitude: null })).status).toBe(422); // exigir local sem ponto da loja
    expect((await g.put('/config', { ...base, fusoHorario: 'Marte/Olimpo' })).status).toBe(422);
    expect((await g.put('/config', { ...base, limiteRosto: 0.9 })).status).toBe(422);
  });

  // -------------------------------------------------------------- cadastro

  it('o gestor escolhe o método e registra o consentimento antes de cadastrar a biometria', async () => {
    const c = await cenario();
    const g = gestao(c.token);
    expect((await g.put(`/colaboradores/${c.maria.id}`, { metodo: 'FACIAL', ativo: true })).status).toBe(204);
    // sem consentimento: recusa
    const semConsentimento = await g.post(`/colaboradores/${c.maria.id}/rosto`, { amostras: amostras(1) });
    expect(semConsentimento.status).toBe(409);
    expect(semConsentimento.body.message).toMatch(/consentimento/i);
    expect((await g.put(`/colaboradores/${c.maria.id}`, { metodo: 'FACIAL', ativo: true, consentimento: true })).status).toBe(204);
    expect((await g.post(`/colaboradores/${c.maria.id}/rosto`, { amostras: amostras(1) })).status).toBe(204);

    const lista = await g.get('/colaboradores');
    const maria = lista.body.find((x: { usuarioId: string }) => x.usuarioId === c.maria.id);
    expect(maria.config).toMatchObject({ metodo: 'FACIAL', ativo: true, consentimentoPorNome: 'Admin Teste' });
    expect(maria.config.consentimentoEm).toBeTruthy();
    expect(maria.biometria).toMatchObject({ cadastrada: true, quantidade: 1 });
    // nada que identifique a pessoa volta pela API
    expect(JSON.stringify(lista.body)).not.toMatch(/amostras|descritor|chavePublica/);
  });

  it('o rosto fica cifrado no banco (nunca os números em claro)', async () => {
    const c = await cenario();
    await pessoaComRosto(c, c.maria.id, 1);
    const [linha] = await AppDataSource.query('SELECT dados FROM ponto_biometrias WHERE usuario_id = $1', [c.maria.id]);
    expect(linha.dados.startsWith('v1.')).toBe(true);
    expect(linha.dados).not.toContain(String(amostras(1)[0][0]).slice(0, 8));
    expect(linha.dados).not.toContain('amostras');
  });

  it('recusa amostras de pessoas diferentes e um rosto que já é de outra pessoa', async () => {
    const c = await cenario();
    const g = gestao(c.token);
    await pessoaComRosto(c, c.maria.id, 1);
    await g.put(`/colaboradores/${c.joao.id}`, { metodo: 'FACIAL', ativo: true, consentimento: true });

    const misturado = await g.post(`/colaboradores/${c.joao.id}/rosto`, { amostras: [leitura(2, 1), leitura(2, 2), leitura(3, 3)] });
    expect(misturado.status).toBe(422);
    expect(misturado.body.message).toMatch(/mesma pessoa/);

    const doColega = await g.post(`/colaboradores/${c.joao.id}/rosto`, { amostras: amostras(1) });
    expect(doColega.status).toBe(409);
    expect(doColega.body.message).toContain('Maria Teste');

    expect((await g.post(`/colaboradores/${c.joao.id}/rosto`, { amostras: amostras(1).slice(0, 2) })).status).toBe(422); // poucas amostras
    expect((await g.post(`/colaboradores/${c.joao.id}/rosto`, { amostras: amostras(2) })).status).toBe(204);
  });

  it('revogar o consentimento apaga a biometria', async () => {
    const c = await cenario();
    const g = gestao(c.token);
    await pessoaComRosto(c, c.maria.id, 1);
    await g.put(`/colaboradores/${c.maria.id}`, { metodo: 'FACIAL', ativo: true, consentimento: false });
    const [{ total }] = await AppDataSource.query('SELECT COUNT(*)::int AS total FROM ponto_biometrias WHERE usuario_id = $1', [c.maria.id]);
    expect(total).toBe(0);
    expect((await g.post(`/colaboradores/${c.maria.id}/rosto`, { amostras: amostras(1) })).status).toBe(409);
  });

  // ------------------------------------------------------------ batida: rosto

  it('bate o ponto pelo rosto: comprovante com NSR e a sequência entrada → saída → retorno → saída', async () => {
    const c = await cenario();
    await pessoaComRosto(c, c.maria.id, 1);
    const aparelhoToken = await novoAparelho(c.token);

    const situacao = await aparelho(aparelhoToken).get('/situacao');
    expect(situacao.body.colaboradores).toEqual([{ usuarioId: c.maria.id, nome: 'Maria Teste', icone: '🙂', metodo: 'FACIAL' }]); // João não tem biometria
    expect(situacao.body).toMatchObject({ terminal: { nome: 'Balcão' }, organizacao: 'Farmácia Teste', exigeFoto: true });

    const tipos: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const res = await bater(aparelhoToken, c.maria.id, leitura(1, 20 + i, 0.02));
      expect(res.status).toBe(201);
      expect(res.body.comprovante).toMatchObject({ nsr: i + 1, nome: 'Maria Teste', organizacao: 'Farmácia Teste', metodo: 'FACIAL' });
      expect(res.body.comprovante.hora).toMatch(/^\d{2}:\d{2}$/);
      tipos.push(res.body.comprovante.tipo);
    }
    expect(tipos).toEqual(['ENTRADA', 'SAIDA_INTERVALO', 'RETORNO_INTERVALO', 'SAIDA', 'ENTRADA']);
  });

  it('não reconhece o rosto de outra pessoa nem uma prova de vida errada, e cada pedido vale uma vez só', async () => {
    const c = await cenario();
    await pessoaComRosto(c, c.maria.id, 1);
    const aparelhoToken = await novoAparelho(c.token);
    const a = aparelho(aparelhoToken);

    const estranho = await bater(aparelhoToken, c.maria.id, leitura(9, 1));
    expect(estranho.status).toBe(401);
    expect(estranho.body.message).toMatch(/Rosto não reconhecido/);

    const inicio = await a.post('/iniciar', { usuarioId: c.maria.id });
    const provaErrada = await a.post('/bater', { desafioId: inicio.body.desafioId, descritor: leitura(1, 30), provaFeita: 'NADA', foto: FOTO });
    expect(provaErrada.status).toBe(422);
    // o pedido foi gasto na tentativa
    expect((await a.post('/bater', { desafioId: inicio.body.desafioId, descritor: leitura(1, 30), provaFeita: inicio.body.prova, foto: FOTO })).status).toBe(410);

    const ok = await a.post('/iniciar', { usuarioId: c.maria.id });
    const dados = { desafioId: ok.body.desafioId, descritor: leitura(1, 31), provaFeita: ok.body.prova, foto: FOTO };
    expect((await a.post('/bater', dados)).status).toBe(201);
    expect((await a.post('/bater', dados)).status).toBe(410); // repetir a mesma resposta não registra de novo
    const [{ total }] = await AppDataSource.query('SELECT COUNT(*)::int AS total FROM ponto_registros');
    expect(total).toBe(1);
  });

  it('exige foto (JPEG de verdade) quando a loja pede', async () => {
    const c = await cenario();
    await pessoaComRosto(c, c.maria.id, 1);
    const aparelhoToken = await novoAparelho(c.token);
    expect((await bater(aparelhoToken, c.maria.id, leitura(1, 40), { foto: undefined })).status).toBe(422);
    expect((await bater(aparelhoToken, c.maria.id, leitura(1, 41), { foto: `data:image/jpeg;base64,${Buffer.alloc(300, 1).toString('base64')}` })).status).toBe(422);
    expect((await bater(aparelhoToken, c.maria.id, leitura(1, 42))).status).toBe(201);
    // a foto fica ligada ao registro e só o gestor a vê
    const registro = (await AppDataSource.query('SELECT id FROM ponto_registros LIMIT 1'))[0];
    const foto = await gestao(c.token).get(`/registros/${registro.id}/foto`).buffer(true).parse((res, cb) => {
      const partes: Buffer[] = [];
      res.on('data', (p: Buffer) => partes.push(p));
      res.on('end', () => cb(null, Buffer.concat(partes)));
    });
    expect(foto.status).toBe(200);
    expect(foto.headers['content-type']).toContain('image/jpeg');
    expect((foto.body as Buffer)[0]).toBe(0xff);
    expect((await gestao(gerarToken(c.maria)).get(`/registros/${registro.id}/foto`)).status).toBe(403);
  });

  it('respeita o intervalo mínimo entre batidas', async () => {
    const c = await cenario();
    await pessoaComRosto(c, c.maria.id, 1);
    await gestao(c.token).put('/config', { exigirFoto: true, exigirProvaDeVida: true, exigirLocal: false, latitude: null, longitude: null, raioMetros: 150, limiteRosto: 0.5, intervaloMinimoSegundos: 60, fusoHorario: 'America/Recife' });
    const aparelhoToken = await novoAparelho(c.token);
    expect((await bater(aparelhoToken, c.maria.id, leitura(1, 50))).status).toBe(201);
    const logo = await bater(aparelhoToken, c.maria.id, leitura(1, 51));
    expect(logo.status).toBe(409);
    expect(logo.body.message).toMatch(/acabou de bater/);
  });

  it('exigir local: dentro do raio passa; fora ou sem localização não', async () => {
    const c = await cenario();
    await pessoaComRosto(c, c.maria.id, 1);
    await gestao(c.token).put('/config', { exigirFoto: true, exigirProvaDeVida: true, exigirLocal: true, latitude: -8.05, longitude: -34.9, raioMetros: 150, limiteRosto: 0.5, intervaloMinimoSegundos: 0, fusoHorario: 'America/Recife' });
    const aparelhoToken = await novoAparelho(c.token);
    expect((await bater(aparelhoToken, c.maria.id, leitura(1, 60))).status).toBe(422); // sem localização
    const longe = await bater(aparelhoToken, c.maria.id, leitura(1, 61), { local: { latitude: -8.06, longitude: -34.9, precisao: 20 } }); // ~1,1 km
    expect(longe.status).toBe(403);
    expect(longe.body.message).toMatch(/fora da área/);
    expect((await bater(aparelhoToken, c.maria.id, leitura(1, 62), { local: { latitude: -8.0505, longitude: -34.9, precisao: 30 } })).status).toBe(201); // ~55 m
    expect((await bater(aparelhoToken, c.maria.id, leitura(1, 63), { local: { latitude: -8.0505, longitude: -34.9, precisao: 5000 } })).status).toBe(422); // localização imprecisa
  });

  // ---------------------------------------------------------------- aparelho

  it('um aparelho revogado para de funcionar na hora, e não dá para bater pela conta de outra loja', async () => {
    const c = await cenario();
    await pessoaComRosto(c, c.maria.id, 1);
    const aparelhoToken = await novoAparelho(c.token);
    expect((await aparelho(aparelhoToken).get('/situacao')).status).toBe(200);

    const outra = await cenario();
    const aparelhoDaOutra = await novoAparelho(outra.token, 'Outra loja');
    const intruso = await aparelho(aparelhoDaOutra).post('/iniciar', { usuarioId: c.maria.id });
    expect(intruso.status).toBe(403);

    const lista = await gestao(c.token).get('/terminais');
    expect(lista.body).toHaveLength(1);
    expect(JSON.stringify(lista.body)).not.toContain(aparelhoToken); // o token só aparece quando é criado
    expect((await gestao(c.token).patch(`/terminais/${lista.body[0].id}`, { ativo: false })).status).toBe(204);
    expect((await aparelho(aparelhoToken).get('/situacao')).status).toBe(401);
    expect((await gestao(outra.token).patch(`/terminais/${lista.body[0].id}`, { ativo: false })).status).toBe(404); // não mexe no aparelho de outra loja
  });

  // ------------------------------------------------------ registro inalterável

  it('o banco recusa alterar ou apagar uma batida', async () => {
    const c = await cenario();
    await pessoaComRosto(c, c.maria.id, 1);
    const aparelhoToken = await novoAparelho(c.token);
    await bater(aparelhoToken, c.maria.id, leitura(1, 70));
    await expect(AppDataSource.query(`UPDATE ponto_registros SET tipo = 'SAIDA'`)).rejects.toThrow(/não podem ser alterados/);
    await expect(AppDataSource.query('DELETE FROM ponto_registros')).rejects.toThrow(/não podem ser alterados/);
  });

  // ------------------------------------------------------- ajustes e espelho

  it('ajustes: incluir esquecida, cancelar errada (com justificativa), espelho e horas', async () => {
    const c = await cenario();
    const g = gestao(c.token);
    await g.put('/config', { exigirFoto: false, exigirProvaDeVida: false, exigirLocal: false, latitude: null, longitude: null, raioMetros: 150, limiteRosto: 0.5, intervaloMinimoSegundos: 0, fusoHorario: 'America/Recife' });
    const dia = (hora: string) => `2026-11-10T${hora}:00-03:00`;

    const sem = await g.post('/ajustes', { acao: 'INCLUIR', usuarioId: c.maria.id, registradoEm: dia('08:00'), tipo: 'ENTRADA', justificativa: 'curto' });
    expect(sem.status).toBe(422);

    const lanc = async (hora: string, tipo: string) => (await g.post('/ajustes', { acao: 'INCLUIR', usuarioId: c.maria.id, registradoEm: dia(hora), tipo, justificativa: 'Esqueceu de bater o ponto' })).body;
    const a1 = await lanc('08:00', 'ENTRADA');
    await lanc('12:00', 'SAIDA_INTERVALO');
    await lanc('13:00', 'RETORNO_INTERVALO');
    const errada = await lanc('18:30', 'SAIDA'); // lançada errada: era 18:00
    expect([a1.nsr, errada.nsr]).toEqual([1, 4]);
    await lanc('18:00', 'SAIDA');

    expect((await g.post('/ajustes', { acao: 'CANCELAR', registroId: errada.id, justificativa: 'Horário lançado errado' })).status).toBe(201);
    expect((await g.post('/ajustes', { acao: 'CANCELAR', registroId: errada.id, justificativa: 'Horário lançado errado' })).status).toBe(409); // já cancelada

    const espelho = await g.get(`/espelho?usuarioId=${c.maria.id}&mes=2026-11`);
    expect(espelho.status).toBe(200);
    expect(espelho.body.dias).toHaveLength(1);
    const dia10 = espelho.body.dias[0];
    expect(dia10.dia).toBe('2026-11-10');
    expect(dia10.minutos).toBe(9 * 60); // 08–12 (4h) + 13–18 (5h); a saída errada não conta
    expect(dia10.incompleto).toBe(false);
    expect(espelho.body.totalMinutos).toBe(540);
    expect(dia10.batidas.map((b: { hora: string; cancelada: boolean }) => [b.hora, b.cancelada])).toEqual([['08:00', false], ['12:00', false], ['13:00', false], ['18:30', true], ['18:00', false]].sort((x, y) => String(x[0]).localeCompare(String(y[0]))));
    expect(dia10.batidas.find((b: { cancelada: boolean }) => b.cancelada)).toMatchObject({ nsr: 4, canceladaPorNsr: 6, origem: 'AJUSTE', metodo: 'MANUAL' });

    // um mês sem batidas vem vazio; batida só de entrada fica "incompleta"
    expect((await g.get(`/espelho?usuarioId=${c.maria.id}&mes=2026-10`)).body.dias).toEqual([]);
    await g.post('/ajustes', { acao: 'INCLUIR', usuarioId: c.maria.id, registradoEm: '2026-11-11T08:00:00-03:00', tipo: 'ENTRADA', justificativa: 'Esqueceu de bater a saída' });
    expect((await g.get(`/espelho?usuarioId=${c.maria.id}&mes=2026-11`)).body).toMatchObject({ diasIncompletos: 1 });

    expect((await g.post('/ajustes', { acao: 'INCLUIR', usuarioId: c.maria.id, registradoEm: '2999-01-01T08:00:00-03:00', tipo: 'ENTRADA', justificativa: 'No futuro, não pode' })).status).toBe(422);
    expect((await gestao(c.token).get(`/espelho?usuarioId=${c.maria.id}&mes=2026-13`)).status).toBe(422);
    // outra loja não enxerga nem cancela
    const outra = await cenario();
    expect((await gestao(outra.token).post('/ajustes', { acao: 'CANCELAR', registroId: a1.id, justificativa: 'Tentativa de outra loja' })).status).toBe(404);
  });

  it('"hoje" lista a equipe habilitada com as batidas do dia', async () => {
    const c = await cenario();
    await pessoaComRosto(c, c.maria.id, 1);
    const aparelhoToken = await novoAparelho(c.token);
    await bater(aparelhoToken, c.maria.id, leitura(1, 80));
    const hoje = await gestao(c.token).get('/hoje');
    expect(hoje.status).toBe(200);
    const maria = hoje.body.pessoas.find((p: { usuarioId: string }) => p.usuarioId === c.maria.id);
    expect(maria.batidas).toHaveLength(1);
    expect(maria.ultima).toMatchObject({ tipo: 'ENTRADA', temFoto: true });
    expect(maria.incompleto).toBe(true);
  });

  // ------------------------------------------------------------------ digital

  describe('digital (WebAuthn)', () => {
    async function pessoaComDigital(c: Awaited<ReturnType<typeof cenario>>, usuarioId: string, celular: CelularFalso) {
      const g = gestao(c.token);
      await g.put('/config', { exigirFoto: true, exigirProvaDeVida: true, exigirLocal: false, latitude: null, longitude: null, raioMetros: 150, limiteRosto: 0.5, intervaloMinimoSegundos: 0, fusoHorario: 'America/Recife' });
      await g.put(`/colaboradores/${usuarioId}`, { metodo: 'DIGITAL', ativo: true, consentimento: true });
      const inicio = await g.post(`/colaboradores/${usuarioId}/digital/iniciar`);
      expect(inicio.status).toBe(200);
      expect(inicio.body.opcoes.authenticatorSelection).toMatchObject({ authenticatorAttachment: 'cross-platform', userVerification: 'required' });
      const confirmar = await g.post(`/colaboradores/${usuarioId}/digital/confirmar`, { desafioId: inicio.body.desafioId, resposta: celular.cadastrar(inicio.body.opcoes) });
      return { inicio, confirmar };
    }

    it('cadastra a digital (celular da pessoa) e bate o ponto por ela', async () => {
      const c = await cenario();
      const celular = new CelularFalso();
      const { confirmar } = await pessoaComDigital(c, c.maria.id, celular);
      expect(confirmar.status).toBe(204);
      const aparelhoToken = await novoAparelho(c.token);

      const a = aparelho(aparelhoToken);
      expect((await a.get('/situacao')).body.colaboradores).toEqual([{ usuarioId: c.maria.id, nome: 'Maria Teste', icone: '🙂', metodo: 'DIGITAL' }]);

      for (let i = 0; i < 2; i += 1) {
        const inicio = await a.post('/iniciar', { usuarioId: c.maria.id });
        expect(inicio.body).toMatchObject({ metodo: 'DIGITAL', prova: null });
        expect(inicio.body.webauthn.allowCredentials).toHaveLength(1);
        expect(inicio.body.webauthn.userVerification).toBe('required');
        const res = await a.post('/bater', { desafioId: inicio.body.desafioId, webauthn: celular.autenticar(inicio.body.webauthn), foto: FOTO });
        expect(res.status).toBe(201);
        expect(res.body.comprovante).toMatchObject({ nsr: i + 1, metodo: 'DIGITAL', tipo: i === 0 ? 'ENTRADA' : 'SAIDA_INTERVALO' });
      }
      // a credencial guardada é cifrada
      const [linha] = await AppDataSource.query(`SELECT dados FROM ponto_biometrias WHERE tipo = 'DIGITAL'`);
      expect(linha.dados.startsWith('v1.')).toBe(true);
    });

    it('recusa: aparelho de outra pessoa, sem verificação do usuário, origem errada, contador repetido e resposta repetida', async () => {
      const c = await cenario();
      const celularMaria = new CelularFalso();
      await pessoaComDigital(c, c.maria.id, celularMaria);
      const aparelhoToken = await novoAparelho(c.token);
      const a = aparelho(aparelhoToken);
      const tentar = async (montar: (o: Record<string, unknown>) => unknown) => {
        const inicio = await a.post('/iniciar', { usuarioId: c.maria.id });
        return a.post('/bater', { desafioId: inicio.body.desafioId, webauthn: montar(inicio.body.webauthn), foto: FOTO });
      };

      // o celular do João não é o da Maria
      expect((await tentar((o) => new CelularFalso().autenticar(o as { challenge: string }))).status).toBe(401);
      // o aparelho não confirmou a digital/biometria de quem o segura
      expect((await tentar((o) => celularMaria.autenticar(o as { challenge: string }, { semVerificacaoDoUsuario: true }))).status).toBe(401);
      // assinado para outro site
      expect((await tentar((o) => celularMaria.autenticar(o as { challenge: string }, { origem: 'https://site-falso.example' }))).status).toBe(401);
      // resposta de um pedido antigo, usada num pedido novo
      const antigo = await a.post('/iniciar', { usuarioId: c.maria.id });
      const respostaAntiga = celularMaria.autenticar(antigo.body.webauthn);
      expect((await tentar(() => respostaAntiga)).status).toBe(401);

      // a boa passa uma vez; repeti-la (mesmo desafio) não registra de novo
      const inicio = await a.post('/iniciar', { usuarioId: c.maria.id });
      const boa = { desafioId: inicio.body.desafioId, webauthn: celularMaria.autenticar(inicio.body.webauthn), foto: FOTO };
      expect((await a.post('/bater', boa)).status).toBe(201);
      expect((await a.post('/bater', boa)).status).toBe(410);
      // contador que não cresce = aparelho clonado
      expect((await tentar((o) => celularMaria.autenticar(o as { challenge: string }, { repetirContador: true }))).status).toBe(401);
      const [{ total }] = await AppDataSource.query('SELECT COUNT(*)::int AS total FROM ponto_registros');
      expect(total).toBe(1);
    });

    it('não cadastra digital sem consentimento, sem verificação do usuário ou de uma origem desconhecida', async () => {
      const c = await cenario();
      const g = gestao(c.token);
      await g.put(`/colaboradores/${c.maria.id}`, { metodo: 'DIGITAL', ativo: true });
      expect((await g.post(`/colaboradores/${c.maria.id}/digital/iniciar`)).status).toBe(409); // sem consentimento

      await g.put(`/colaboradores/${c.maria.id}`, { metodo: 'DIGITAL', ativo: true, consentimento: true });
      const inicio = await g.post(`/colaboradores/${c.maria.id}/digital/iniciar`);
      const semUv = await g.post(`/colaboradores/${c.maria.id}/digital/confirmar`, { desafioId: inicio.body.desafioId, resposta: new CelularFalso().cadastrar(inicio.body.opcoes, { semVerificacaoDoUsuario: true }) });
      expect(semUv.status).toBe(422);

      const outraOrigem = await request(app).post(`/api/ponto/colaboradores/${c.maria.id}/digital/iniciar`).set('Authorization', `Bearer ${c.token}`).set('Origin', 'https://site-falso.example').send({});
      expect(outraOrigem.status).toBe(500); // bloqueada já pelo CORS, antes de chegar na regra
    });
  });
});
