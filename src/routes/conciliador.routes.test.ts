import request from 'supertest';
import { createApp } from '../app';
import { AppDataSource } from '../config/data-source';
import { resetDb } from '../tests/helpers/db';
import { criarAdmin, criarFuncionario, criarOrganizacao, gerarToken } from '../tests/helpers/factory';

/** O que a tela do conciliador salva: relatórios lidos + decisões. O servidor só exige o objeto `files`. */
const sessao = (extra: Record<string, unknown> = {}) => ({
  files: { trier: { fileName: 'vendas.xls', lines: ['268648 1 CARTAO 30/07/26 07:20'], rows: [{ numero: '268648', valor: 44.99 }] }, pagpix: null, cielo: null, fechamento: null },
  toleranceValue: 0.5,
  toleranceHours: 2,
  manualMatches: {},
  ...extra,
});

describe('/api/conciliador', () => {
  const app = createApp();
  beforeEach(resetDb);

  async function contexto() {
    const org = await criarOrganizacao();
    const admin = await criarAdmin(org.id);
    return { org, token: gerarToken(admin) };
  }
  const chamar = (token: string) => ({
    get: (url: string) => request(app).get(`/api/conciliador${url}`).set('Authorization', `Bearer ${token}`),
    put: (url: string, corpo: object) => request(app).put(`/api/conciliador${url}`).set('Authorization', `Bearer ${token}`).send(corpo),
    del: (url: string) => request(app).delete(`/api/conciliador${url}`).set('Authorization', `Bearer ${token}`),
    arquivo: (chave: string, conteudo: Buffer, nome = 'relatório Trier.pdf', tipo = 'application/pdf') =>
      request(app).put(`/api/conciliador/arquivos/${chave}`).set('Authorization', `Bearer ${token}`).set('Content-Type', tipo).set('x-nome-arquivo', encodeURIComponent(nome)).send(conteudo),
  });
  const binario = (r: request.Request) =>
    r.buffer(true).parse((res, cb) => {
      const partes: Buffer[] = [];
      res.on('data', (c: Buffer) => partes.push(c));
      res.on('end', () => cb(null, Buffer.concat(partes)));
    });

  // ------------------------------------------------------------------ acesso

  it('só ADMIN/GERENTE; sem token 401, funcionário 403', async () => {
    const c = await contexto();
    const funcionario = await criarFuncionario(c.org.id);
    expect((await request(app).get('/api/conciliador/sessao')).status).toBe(401);
    expect((await chamar(gerarToken(funcionario)).get('/sessao')).status).toBe(403);
    expect((await chamar(gerarToken(funcionario)).get('/arquivos')).status).toBe(403);
  });

  // ------------------------------------------------------------------ sessão

  it('começa vazia; salva e devolve igual, com quem salvou e quando', async () => {
    const c = await contexto();
    const api = chamar(c.token);
    expect((await api.get('/sessao')).body).toEqual({ sessao: null });

    const salvo = await api.put('/sessao', { dados: sessao(), baseadoEm: null });
    expect(salvo.status).toBe(200);
    expect(salvo.body).toMatchObject({ atualizadoPorNome: 'Admin Teste' });
    expect(new Date(salvo.body.atualizadoEm).getTime()).toBeGreaterThan(Date.now() - 60_000);

    const lido = await api.get('/sessao');
    expect(lido.body.sessao.dados).toEqual(sessao());
    expect(lido.body.sessao).toMatchObject({ atualizadoEm: salvo.body.atualizadoEm, atualizadoPorNome: 'Admin Teste' });
  });

  it('a marca da versão (sem baixar os relatórios) acompanha cada salvamento e é isolada por organização', async () => {
    const c = await contexto();
    const api = chamar(c.token);
    expect((await api.get('/sessao/marca')).body).toEqual({ marca: null });

    const salvo = await api.put('/sessao', { dados: sessao(), baseadoEm: null });
    const marca = await api.get('/sessao/marca');
    expect(marca.status).toBe(200);
    expect(marca.body).toEqual({ marca: { atualizadoEm: salvo.body.atualizadoEm, atualizadoPorNome: 'Admin Teste' } });
    expect(JSON.stringify(marca.body)).not.toContain('268648'); // nenhum dado dos relatórios vai junto

    const outra = await criarOrganizacao();
    const outroAdmin = await criarAdmin(outra.id);
    expect((await chamar(gerarToken(outroAdmin)).get('/sessao/marca')).body).toEqual({ marca: null });
  });

  it('atualizar exige a marca da versão carregada: outro aparelho que salvou antes gera 409 (sem sobrescrever)', async () => {
    const c = await contexto();
    const api = chamar(c.token);
    const v1 = (await api.put('/sessao', { dados: sessao(), baseadoEm: null })).body.atualizadoEm;
    const v2 = (await api.put('/sessao', { dados: sessao({ toleranceValue: 1 }), baseadoEm: v1 })).body.atualizadoEm;
    expect(v2).not.toBe(v1);

    // um segundo aparelho ainda estava na v1
    const conflito = await api.put('/sessao', { dados: sessao({ toleranceValue: 9 }), baseadoEm: v1 });
    expect(conflito.status).toBe(409);
    expect(conflito.body.details).toMatchObject({ atualizadoEm: v2, atualizadoPorNome: 'Admin Teste' });
    expect((await api.get('/sessao')).body.sessao.dados.toleranceValue).toBe(1); // nada foi perdido

    // quem nunca carregou nada (baseadoEm nulo) também não pode atropelar uma sessão existente...
    expect((await api.put('/sessao', { dados: sessao(), baseadoEm: null })).status).toBe(409);
    // ...a não ser que escolha manter a própria versão
    const forcado = await api.put('/sessao', { dados: sessao({ toleranceValue: 7 }), baseadoEm: v1, forcar: true });
    expect(forcado.status).toBe(200);
    expect((await api.get('/sessao')).body.sessao.dados.toleranceValue).toBe(7);
  });

  it('valida o formato e o tamanho do estado', async () => {
    const c = await contexto();
    const api = chamar(c.token);
    expect((await api.put('/sessao', { dados: { semArquivos: true }, baseadoEm: null })).status).toBe(422);
    expect((await api.put('/sessao', { baseadoEm: null })).status).toBe(422);
    const enorme = sessao({ lixo: 'x'.repeat(10.5 * 1024 * 1024) });
    const grande = await api.put('/sessao', { dados: enorme, baseadoEm: null });
    expect([413]).toContain(grande.status); // passa do limite do servidor (10 MB de estado)
  });

  it('apagar a sessão a esvazia (e dá para salvar de novo sem marca)', async () => {
    const c = await contexto();
    const api = chamar(c.token);
    await api.put('/sessao', { dados: sessao(), baseadoEm: null });
    expect((await api.del('/sessao')).status).toBe(204);
    expect((await api.get('/sessao')).body).toEqual({ sessao: null });
    expect((await api.put('/sessao', { dados: sessao(), baseadoEm: null })).status).toBe(200);
  });

  // ---------------------------------------------------------------- arquivos

  it('guarda o arquivo ORIGINAL de cada fonte e devolve byte a byte, com o nome (acentos) preservado', async () => {
    const c = await contexto();
    const api = chamar(c.token);
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from([0, 1, 2, 250, 251, 255])]);
    const xls = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 9, 9, 9]);

    const a = await api.arquivo('trier', xls, 'Relação de vendas — Trier.xls', 'application/vnd.ms-excel');
    expect(a.status).toBe(200);
    expect(a.body).toMatchObject({ chave: 'trier', nome: 'Relação de vendas — Trier.xls', tamanho: xls.length });
    await api.arquivo('cielo', pdf, 'Cielo detalhado.pdf');

    const lista = await api.get('/arquivos');
    expect(lista.body.map((x: { chave: string; nome: string; tamanho: number }) => [x.chave, x.nome, x.tamanho])).toEqual([['cielo', 'Cielo detalhado.pdf', pdf.length], ['trier', 'Relação de vendas — Trier.xls', xls.length]]);
    expect(JSON.stringify(lista.body)).not.toMatch(/conteudo/);

    const baixou = await binario(api.get('/arquivos/trier'));
    expect(baixou.status).toBe(200);
    expect(baixou.headers['content-type']).toContain('application/vnd.ms-excel');
    expect(decodeURIComponent(baixou.headers['content-disposition'])).toContain('Relação de vendas — Trier.xls');
    expect(Buffer.compare(baixou.body as Buffer, xls)).toBe(0);
    expect(Buffer.compare((await binario(api.get('/arquivos/cielo'))).body as Buffer, pdf)).toBe(0);
  });

  it('enviar de novo a mesma fonte substitui (um arquivo por fonte)', async () => {
    const c = await contexto();
    const api = chamar(c.token);
    await api.arquivo('pagpix', Buffer.from('%PDF primeiro'), 'a.pdf');
    await api.arquivo('pagpix', Buffer.from('%PDF segundo, maior'), 'b.pdf');
    const lista = await api.get('/arquivos');
    expect(lista.body).toHaveLength(1);
    expect(lista.body[0]).toMatchObject({ chave: 'pagpix', nome: 'b.pdf' });
    expect((await binario(api.get('/arquivos/pagpix'))).body.toString()).toBe('%PDF segundo, maior');
  });

  it('valida: fonte desconhecida, arquivo vazio, sem corpo binário; 404 ao baixar o que não existe', async () => {
    const c = await contexto();
    const api = chamar(c.token);
    expect((await api.arquivo('outra', Buffer.from('x'))).status).toBe(422);
    expect((await api.arquivo('trier', Buffer.alloc(0))).status).toBe(422);
    const emJson = await request(app).put('/api/conciliador/arquivos/trier').set('Authorization', `Bearer ${c.token}`).send({ nao: 'e binario' });
    expect(emJson.status).toBe(415);
    expect((await api.get('/arquivos/fechamento')).status).toBe(404);
  });

  it('apagar um arquivo, ou todos', async () => {
    const c = await contexto();
    const api = chamar(c.token);
    await api.arquivo('trier', Buffer.from('1'));
    await api.arquivo('cielo', Buffer.from('2'));
    expect((await api.del('/arquivos/trier')).status).toBe(204);
    expect((await api.get('/arquivos')).body.map((x: { chave: string }) => x.chave)).toEqual(['cielo']);
    expect((await api.del('/arquivos')).status).toBe(204);
    expect((await api.get('/arquivos')).body).toEqual([]);
    expect((await api.del('/arquivos/trier')).status).toBe(204); // apagar o que já não está é inofensivo
  });

  // ------------------------------------------------------------- isolamento

  it('uma organização não vê, baixa, altera nem apaga o que é de outra', async () => {
    const a = await contexto();
    const b = await contexto();
    await chamar(a.token).put('/sessao', { dados: sessao(), baseadoEm: null });
    await chamar(a.token).arquivo('trier', Buffer.from('segredo da A'));

    const deB = chamar(b.token);
    expect((await deB.get('/sessao')).body).toEqual({ sessao: null });
    expect((await deB.get('/arquivos')).body).toEqual([]);
    expect((await deB.get('/arquivos/trier')).status).toBe(404);
    await deB.del('/sessao');
    await deB.del('/arquivos');
    expect((await chamar(a.token).get('/sessao')).body.sessao).not.toBeNull();
    expect((await chamar(a.token).get('/arquivos')).body).toHaveLength(1);

    const [{ total }] = await AppDataSource.query('SELECT COUNT(*)::int AS total FROM conciliador_sessoes');
    expect(total).toBe(1);
  });
});
