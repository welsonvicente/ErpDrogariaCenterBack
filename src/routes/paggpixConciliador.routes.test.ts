import http from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import { AppDataSource } from '../config/data-source';
import { createApp } from '../app';
import { PaggpixConexao } from '../models/PaggpixConexao';
import { dataHoraBrasilia, PaggpixService } from '../services/PaggpixService';
import { resetDb } from '../tests/helpers/db';
import { criarAdmin, criarFuncionario, criarOrganizacao, gerarToken } from '../tests/helpers/factory';

const CLIENT_ID = 'client-id-de-teste-ABCD';
const CLIENT_SECRET = 'segredo-de-teste-que-nao-pode-vazar';
const BASIC_BOM = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`;

interface Pagamento { pix_id: string; value: string; created: string; receivable_value?: string }
const pagamento = (id: string, valor: string, created: string): Pagamento => ({ pix_id: id, value: valor, created });

/** PaggPix de mentira: autenticação Basic, listagem paginada de DONE com filtro de datas, e falhas programáveis. */
function criarPaggpixFalso() {
  const estado = {
    pagos: [] as Pagamento[],
    urls: [] as string[],
    falhas: [] as number[], // status HTTP a devolver antes de responder de verdade
  };
  const servidor = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    estado.urls.push(url.pathname + url.search);
    res.setHeader('content-type', 'application/json');
    if (req.headers.authorization !== BASIC_BOM) {
      res.statusCode = 401;
      return void res.end('{"error":"Unauthorized","message":"credenciais","status_code":401}');
    }
    const falha = estado.falhas.shift();
    if (falha) {
      res.statusCode = falha;
      return void res.end('{}');
    }
    if (url.pathname === '/accounts/me') return void res.end('{"name":"DROGCENTER"}');
    if (url.pathname === '/payments') {
      const ini = Date.parse(url.searchParams.get('start_date') ?? '');
      const fim = Date.parse(url.searchParams.get('end_date') ?? '');
      const take = Number(url.searchParams.get('take') ?? 100);
      const skip = Number(url.searchParams.get('skip') ?? 0);
      if (url.searchParams.get('status') !== 'DONE') return void res.end(JSON.stringify({ items: [], start: 0, end: 0, total: 0 }));
      const dentro = estado.pagos.filter((p) => Date.parse(p.created) >= ini && Date.parse(p.created) < fim);
      const items = dentro.slice(skip, skip + take);
      return void res.end(JSON.stringify({ items, start: skip, end: skip + items.length, total: dentro.length }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
  return new Promise<{ url: string; estado: typeof estado; fechar: () => Promise<void> }>((resolve) =>
    servidor.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}`, estado, fechar: () => new Promise((r) => servidor.close(() => r())) })),
  );
}

describe('PaggPix no Conciliador', () => {
  const app = createApp();
  let paggpix: Awaited<ReturnType<typeof criarPaggpixFalso>>;
  const original = { ...PaggpixService.opcoes };

  beforeAll(async () => {
    paggpix = await criarPaggpixFalso();
    PaggpixService.opcoes = { ...original, urlBase: paggpix.url, esperarMs: 1 };
  });
  afterAll(async () => {
    PaggpixService.opcoes = original;
    await paggpix.fechar();
  });
  beforeEach(async () => {
    await resetDb();
    paggpix.estado.pagos = [];
    paggpix.estado.urls = [];
    paggpix.estado.falhas = [];
  });

  async function contexto(configurar = true) {
    const org = await criarOrganizacao();
    const admin = await criarAdmin(org.id);
    const token = gerarToken(admin);
    if (configurar) await request(app).put('/api/conciliador/paggpix').set('Authorization', `Bearer ${token}`).send({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
    return { org, token };
  }
  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  const buscar = (t: string, de = '2026-12-06', ate = '2026-12-06') => request(app).get('/api/conciliador/paggpix/recebimentos').query({ de, ate }).set(auth(t));

  it('converte instante UTC para data/hora de Brasília', () => {
    expect(dataHoraBrasilia('2026-12-06T02:59:59.000Z')).toEqual({ data: '05/12/2026', hora: '23:59:59' });
    expect(dataHoraBrasilia('2026-12-06T18:16:07.000Z')).toEqual({ data: '06/12/2026', hora: '15:16:07' });
    expect(dataHoraBrasilia('lixo')).toBeNull();
  });

  describe('credenciais', () => {
    it('só gerente acessa', async () => {
      const org = await criarOrganizacao();
      const func = await criarFuncionario(org.id);
      expect((await request(app).get('/api/conciliador/paggpix').set(auth(gerarToken(func)))).status).toBe(403);
      expect((await request(app).get('/api/conciliador/paggpix')).status).toBe(401);
    });

    it('guarda cifrado, nunca devolve o segredo e mostra só o final do Client ID', async () => {
      const { org, token } = await contexto(false);
      const antes = await request(app).get('/api/conciliador/paggpix').set(auth(token));
      expect(antes.body).toEqual({ configurada: false, clientIdFinal: null, atualizadoEm: null });

      const salvo = await request(app).put('/api/conciliador/paggpix').set(auth(token)).send({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
      expect(salvo.status).toBe(200);
      expect(salvo.body.configurada).toBe(true);
      expect(salvo.body.clientIdFinal).toBe('ABCD');
      expect(JSON.stringify(salvo.body)).not.toContain(CLIENT_SECRET);
      expect(JSON.stringify((await request(app).get('/api/conciliador/paggpix').set(auth(token))).body)).not.toContain(CLIENT_SECRET);

      const linha = await AppDataSource.getRepository(PaggpixConexao).findOneByOrFail({ organizacaoId: org.id });
      expect(linha.clientSecretCifrado).not.toContain(CLIENT_SECRET);
      expect(linha.clientIdCifrado).not.toContain(CLIENT_ID);
    });

    it('exige os dois campos na primeira vez e deixa trocar só o segredo depois', async () => {
      const { token } = await contexto(false);
      expect((await request(app).put('/api/conciliador/paggpix').set(auth(token)).send({ clientId: CLIENT_ID })).status).toBe(422);

      await request(app).put('/api/conciliador/paggpix').set(auth(token)).send({ clientId: CLIENT_ID, clientSecret: 'segredo-antigo' });
      expect((await request(app).post('/api/conciliador/paggpix/testar').set(auth(token)).send({})).body.ok).toBe(false);
      await request(app).put('/api/conciliador/paggpix').set(auth(token)).send({ clientSecret: CLIENT_SECRET }); // mantém o Client ID
      const teste = await request(app).post('/api/conciliador/paggpix/testar').set(auth(token)).send({});
      expect(teste.body.ok).toBe(true);
    });

    it('testa credenciais ainda não salvas e explica o erro das erradas (sem 401)', async () => {
      const { token } = await contexto(false);
      const bom = await request(app).post('/api/conciliador/paggpix/testar').set(auth(token)).send({ clientId: CLIENT_ID, clientSecret: CLIENT_SECRET });
      expect(bom.status).toBe(200);
      expect(bom.body.ok).toBe(true);
      const ruim = await request(app).post('/api/conciliador/paggpix/testar').set(auth(token)).send({ clientId: CLIENT_ID, clientSecret: 'errado' });
      expect(ruim.status).toBe(200);
      expect(ruim.body.ok).toBe(false);
      expect(ruim.body.mensagem).toMatch(/recusou as credenciais/i);
      expect(JSON.stringify(ruim.body)).not.toContain('errado');
    });

    it('remove a conexão', async () => {
      const { token } = await contexto();
      expect((await request(app).delete('/api/conciliador/paggpix').set(auth(token))).status).toBe(204);
      expect((await request(app).get('/api/conciliador/paggpix').set(auth(token))).body.configurada).toBe(false);
    });

    it('cada organização enxerga só a sua', async () => {
      await contexto();
      const outra = await criarOrganizacao();
      const t2 = gerarToken(await criarAdmin(outra.id));
      expect((await request(app).get('/api/conciliador/paggpix').set(auth(t2))).body.configurada).toBe(false);
      expect((await buscar(t2)).status).toBe(422);
    });
  });

  describe('recebimentos', () => {
    it('pede as credenciais antes', async () => {
      const { token } = await contexto(false);
      const res = await buscar(token);
      expect(res.status).toBe(422);
      expect(res.body.message ?? res.body.error).toMatch(/Configure o Client ID/i);
    });

    it('valida o período', async () => {
      const { token } = await contexto();
      expect((await buscar(token, 'ontem', '2026-12-05')).status).toBe(422);
      expect((await buscar(token, '2026-12-06', '2026-12-05')).status).toBe(422);
      expect((await buscar(token, '2026-12-01', '2026-12-20')).status).toBe(422); // 20 dias > 14
      expect((await buscar(token, '2026-12-01', '2026-12-14')).status).toBe(200); // 14 dias
    });

    it('devolve só os pagos do dia de Brasília, no formato do conciliador', async () => {
      const { token } = await contexto();
      paggpix.estado.pagos = [
        pagamento('antes', '9.00', '2026-12-06T02:59:59.000Z'), // 05/12 23:59 em Brasília: fora
        pagamento('a', '10.50', '2026-12-06T03:00:00.000Z'), // 06/12 00:00: dentro
        { ...pagamento('b', '25.00', '2026-12-06T18:16:07.000Z'), receivable_value: '24.87' },
        pagamento('c', '7.25', '2026-12-07T02:59:59.000Z'), // 06/12 23:59: dentro
        pagamento('depois', '3.00', '2026-12-07T03:00:00.000Z'), // 07/12 00:00: fora
      ];
      const res = await buscar(token);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(3);
      expect(res.body.valorTotal).toBe(42.75);
      expect(res.body.recebimentos.map((r: { pixId: string }) => r.pixId)).toEqual(['a', 'b', 'c']);
      expect(res.body.recebimentos[1]).toMatchObject({
        data: '06/12/2026', hora: '15:16:07', status: 'PAGO', valor: 25, tipo: null, semCanal: true, operador: null, operadorOriginal: '', pixId: 'b',
      });
      // o líquido é o "receivable_value"; sem ele, fica nulo (nunca zero)
      expect(res.body.recebimentos.map((r: { valorLiquido: number | null }) => r.valorLiquido)).toEqual([null, 24.87, null]);
      // a primeira consulta usa Basic, só DONE e o dia de Brasília inteiro
      expect(paggpix.estado.urls[0]).toContain('status=DONE');
      expect(paggpix.estado.urls[0]).toContain(encodeURIComponent('2026-12-06T03:00:00.000Z'));
      expect(paggpix.estado.urls[0]).toContain(encodeURIComponent('2026-12-07T03:00:00.000Z'));
    });

    it('percorre todas as páginas', async () => {
      const { token } = await contexto();
      paggpix.estado.pagos = Array.from({ length: 230 }, (_, i) => pagamento(`p${i}`, '1.00', `2026-12-06T${String(10 + Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00.000Z`));
      const res = await buscar(token);
      expect(res.body.total).toBe(230);
      expect(res.body.valorTotal).toBe(230);
      expect(paggpix.estado.urls.filter((u) => u.startsWith('/payments')).length).toBe(3);
    });

    it('tenta de novo em 429/5xx e consegue', async () => {
      const { token } = await contexto();
      paggpix.estado.pagos = [pagamento('a', '5.00', '2026-12-06T12:00:00.000Z')];
      paggpix.estado.falhas = [429, 503];
      const res = await buscar(token);
      expect(res.status).toBe(200);
      expect(res.body.total).toBe(1);
    });

    it('vira 502 (não 401) quando o PaggPix cai ou recusa as credenciais', async () => {
      const { token } = await contexto();
      paggpix.estado.falhas = [500, 500, 500];
      const fora = await buscar(token);
      expect(fora.status).toBe(502);
      expect(fora.body.message ?? fora.body.error).toMatch(/indispon/i);

      await request(app).put('/api/conciliador/paggpix').set(auth(token)).send({ clientSecret: 'trocado-e-errado' });
      const recusa = await buscar(token);
      expect(recusa.status).toBe(502);
      expect(recusa.body.message ?? recusa.body.error).toMatch(/recusou as credenciais/i);
      expect(JSON.stringify(recusa.body)).not.toContain('trocado-e-errado');
    });
  });
});
