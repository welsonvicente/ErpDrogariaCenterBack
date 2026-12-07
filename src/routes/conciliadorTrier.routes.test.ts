import http from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import { createApp } from '../app';
import { EstoqueTrierService } from '../services/EstoqueTrierService';
import { formaDaCondicao } from '../services/ConciliadorTrierService';
import { resetDb } from '../tests/helpers/db';
import { criarAdmin, criarFuncionario, criarOrganizacao, gerarToken } from '../tests/helpers/factory';

const TOKEN_BOM = 'token-secreto-da-trier';

/** Trier de mentira com vendas, devoluções e parcelas de cartão/PIX, na mesma forma da API real (parcelas = objeto por loja). */
function criarTrierFalso() {
  const estado = {
    vendas: [] as Array<Record<string, unknown>>,
    cancelamentos: [] as Array<Record<string, unknown>>,
    transacoes: [] as Array<Record<string, unknown>>,
    urls: [] as string[],
  };
  const servidor = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    estado.urls.push(url.pathname + url.search);
    if (req.headers.authorization !== `Bearer ${TOKEN_BOM}`) {
      res.statusCode = 401;
      return void res.end('{"erro":"nao autorizado"}');
    }
    const de = Number(url.searchParams.get('primeiroRegistro') ?? 0);
    const n = Number(url.searchParams.get('quantidadeRegistros') ?? 50);
    res.setHeader('content-type', 'application/json');
    const base = '/sgfpod1/rest/integracao';
    if (url.pathname === `${base}/venda/obter-v1`) return void res.end(JSON.stringify(estado.vendas.slice(de, de + n)));
    if (url.pathname === `${base}/venda/cancelamento/obter-v1`) return void res.end(JSON.stringify(estado.cancelamentos.slice(de, de + n)));
    if (url.pathname === `${base}/parcelas-cartao/obter-v1`) {
      return void res.end(JSON.stringify({ codigoLoja: 1, cnpjLoja: '00', razaoSocial: 'LOJA', transacoes: estado.transacoes.slice(de, de + n) }));
    }
    res.statusCode = 404;
    res.end('nao existe');
  });
  return new Promise<{ url: string; estado: typeof estado; fechar: () => Promise<void> }>((resolve) =>
    servidor.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/sgfpod1`, estado, fechar: () => new Promise((r) => servidor.close(() => r())) })),
  );
}

const venda = (numeroNota: number, hora: string, cond: string, liquidos: number[], extra: Record<string, unknown> = {}) => ({
  numeroNota,
  dataEmissao: '2026-12-05',
  horaEmissao: `${hora}-0300`,
  codigoVendedor: 15,
  entrega: false,
  condicaoPagamento: { codigo: 1, nome: cond },
  itens: liquidos.map((v) => ({ valorTotalBruto: v, valorTotalLiquido: v })),
  ...extra,
});
const parcela = (documentoFiscal: number, nomeCartao: 'PIX' | 'TODOS OS CARTOES', total: number, taxa = 0, extra: Record<string, unknown> = {}) => ({
  idTransacao: `VE:${documentoFiscal}`,
  documentoFiscal,
  nomeCartao,
  modalidadeVenda: nomeCartao === 'PIX' ? null : 'DEBITO',
  idTransacaoPIX: '',
  valorParcela: Math.round((total - taxa) * 100) / 100,
  valorTaxas: taxa,
  valorTotal: total,
  ...extra,
});

describe('/api/conciliador/trier/vendas', () => {
  const app = createApp();
  let trier: Awaited<ReturnType<typeof criarTrierFalso>>;

  beforeAll(async () => {
    trier = await criarTrierFalso();
    EstoqueTrierService.opcoesCliente = { intervaloMinMs: 0, esperaBaseMs: 1 };
  });
  afterAll(async () => {
    await trier.fechar();
    EstoqueTrierService.opcoesCliente = {};
  });
  beforeEach(async () => {
    await resetDb();
    trier.estado.vendas = [];
    trier.estado.cancelamentos = [];
    trier.estado.transacoes = [];
    trier.estado.urls = [];
  });

  async function contexto(configurar = true) {
    const org = await criarOrganizacao();
    const admin = await criarAdmin(org.id);
    const token = gerarToken(admin);
    if (configurar) await request(app).put('/api/estoque/trier').set({ Authorization: `Bearer ${token}` }).send({ urlBase: trier.url, token: TOKEN_BOM, diasSemVenda: 90 });
    return { org, token };
  }
  const buscar = (token: string, de = '2026-12-05', ate = '2026-12-05') => request(app).get(`/api/conciliador/trier/vendas?de=${de}&ate=${ate}`).set({ Authorization: `Bearer ${token}` });

  it('só gerente acessa', async () => {
    const org = await criarOrganizacao();
    const func = await criarFuncionario(org.id);
    expect((await buscar(gerarToken(func))).status).toBe(403);
  });

  it('pede a conexão com o Trier antes', async () => {
    const { token } = await contexto(false);
    const res = await buscar(token);
    expect(res.status).toBe(422);
    expect(res.body.message ?? res.body.error).toMatch(/Configure o endere/i);
  });

  it('valida o período', async () => {
    const { token } = await contexto();
    expect((await buscar(token, 'ontem', '2026-12-05')).status).toBe(422);
    expect((await buscar(token, '2026-12-06', '2026-12-05')).status).toBe(422);
    expect((await buscar(token, '2026-12-01', '2026-12-09')).status).toBe(422); // 9 dias > 7
    expect((await buscar(token, '2026-12-01', '2026-12-07')).status).toBe(200); // 7 dias
  });

  it('monta PIX, cartão, dinheiro, pagamento dividido, desconto e devolução no formato do conciliador', async () => {
    const { token } = await contexto();
    trier.estado.vendas = [
      venda(100, '15:16:07', 'PIX', [10]),
      venda(101, '08:00:00', 'CARTAO', [24], { codigoVendedor: 8, entrega: true }),
      venda(102, '09:30:00', 'DINHEIRO', [51.99]), // sem parcela: só dinheiro
      venda(103, '10:00:00', 'PIX', [100, 25.36]), // PIX 65,36 + o resto em dinheiro
      venda(104, '11:00:00', 'CARTAO', [0], { itens: [{ valorTotalBruto: 100, valorTotalLiquido: 90 }] }), // 10% de desconto
      venda(999, '12:00:00', 'PIX', [5], { dataEmissao: '2026-12-09' }), // fora do período
    ];
    trier.estado.transacoes = [parcela(100, 'PIX', 10, 0.05), parcela(101, 'TODOS OS CARTOES', 24, 0.19), parcela(103, 'PIX', 65.36), parcela(104, 'TODOS OS CARTOES', 90, 0.7)];
    trier.estado.cancelamentos = [{ ...venda(110, '09:15:51', 'DINHEIRO', [51.99]), numeroNotaOrigem: 102, tipoCancelamento: 'D' }];

    const res = await buscar(token);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ de: '2026-12-05', ate: '2026-12-05', total: 6, comPixOuCartao: 4, devolucoes: 1 });
    const porNumero = Object.fromEntries(res.body.vendas.map((v: { numero: string }) => [v.numero, v]));

    expect(porNumero['100']).toMatchObject({ forma: 'PIX', operador: '15', tele: '', isDev: false, data: '05/12/2026', hora: '15:16:07', valor: 10, pagamentos: [{ forma: 'PIX', valor: 10 }] });
    expect(porNumero['101']).toMatchObject({ forma: 'CARTAO', operador: '8', tele: 'Sim', valor: 24, pagamentos: [{ forma: 'CARTAO', valor: 24 }] });
    expect(porNumero['102']).toMatchObject({ forma: 'DINHEIRO', valor: 51.99, pagamentos: [] });
    expect(porNumero['103']).toMatchObject({ forma: 'PIX', valor: 125.36, pagamentos: [{ forma: 'PIX', valor: 65.36 }, { forma: 'DINHEIRO', valor: 60 }] });
    expect(porNumero['104']).toMatchObject({ valor: 90, valorBruto: 100, descontoValor: 10, descontoPercentual: 10, valorLiquido: 90 });
    // devolução: valores negativos, sem desconto, com a forma da venda devolvida como único pagamento (igual ao relatório do Trier)
    expect(porNumero['110']).toMatchObject({ isDev: true, numeroOrigem: '102', forma: 'DINHEIRO', valor: -51.99, valorBruto: -51.99, valorLiquido: -51.99, descontoValor: 0, pagamentos: [{ forma: 'DINHEIRO', valor: 51.99 }] });
    expect(porNumero['999']).toBeUndefined();
    // ordenado por horário (a devolução das 09:15 vem antes da venda das 09:30)
    expect(res.body.vendas.map((v: { numero: string }) => v.numero)).toEqual(['101', '110', '102', '103', '104', '100']);
  });

  it('cartão parcelado: soma das parcelas (líquido + taxa) é o valor pago no cartão', async () => {
    const { token } = await contexto();
    trier.estado.vendas = [venda(200, '10:00:00', 'CARTAO', [300])];
    trier.estado.transacoes = [1, 2, 3].map((n) => parcela(200, 'TODOS OS CARTOES', 100, 3, { numeroParcela: n, totalParcelas: 3, modalidadeVenda: 'CREDITO' }));
    const { body } = await buscar(token);
    expect(body.vendas[0]).toMatchObject({ forma: 'CARTAO', valor: 300, pagamentos: [{ forma: 'CARTAO', valor: 300 }] });
  });

  it('lê as parcelas em várias páginas', async () => {
    const { token } = await contexto();
    trier.estado.vendas = Array.from({ length: 3 }, (_, i) => venda(300 + i, '10:00:00', 'PIX', [10]));
    // 1.001 parcelas (de outros documentos) empurram as das vendas para a 3ª página
    trier.estado.transacoes = [...Array.from({ length: 1001 }, (_, i) => parcela(50_000 + i, 'PIX', 1)), parcela(300, 'PIX', 10), parcela(301, 'PIX', 10), parcela(302, 'PIX', 10)];
    const { body } = await buscar(token);
    expect(body.comPixOuCartao).toBe(3);
    expect(trier.estado.urls.filter((u) => u.includes('/parcelas-cartao/')).length).toBe(3);
  });

  it('token recusado pelo Trier vira 502 (não derruba o login do PharmaMind)', async () => {
    const { token } = await contexto();
    await request(app).put('/api/estoque/trier').set({ Authorization: `Bearer ${token}` }).send({ urlBase: trier.url, token: 'token-errado', diasSemVenda: 90 });
    const res = await buscar(token);
    expect(res.status).toBe(502);
    expect(res.body.message ?? res.body.error).toMatch(/recusou o token/i);
  });

  it('formaDaCondicao entende os nomes das condições de pagamento do Trier', () => {
    expect(formaDaCondicao('GANHOU 15% DIN', [])).toBe('DINHEIRO');
    expect(formaDaCondicao('GANHOU 10%-CART', [])).toBe('CARTAO');
    expect(formaDaCondicao('CREDIÁRIO', [])).toBe('CREDIARIO');
    expect(formaDaCondicao('Pix', [])).toBe('PIX');
    expect(formaDaCondicao('QUALQUER COISA', [{ forma: 'PIX', valor: 5 }, { forma: 'CARTAO', valor: 9 }])).toBe('CARTAO');
    expect(formaDaCondicao(undefined, [])).toBe('DINHEIRO');
  });
});
