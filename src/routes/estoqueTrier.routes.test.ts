import http from 'http';
import { AddressInfo } from 'net';
import request from 'supertest';
import { createApp } from '../app';
import { AppDataSource } from '../config/data-source';
import { EstoqueTrierService } from '../services/EstoqueTrierService';
import { resetDb } from '../tests/helpers/db';
import { criarAdmin, criarFuncionario, criarOrganizacao, gerarToken } from '../tests/helpers/factory';

const TOKEN_BOM = 'token-secreto-da-trier';
const diasAtras = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 19) + '-0300';

/** Servidor Trier de mentira: mesma forma de URL, paginação e autenticação da API real. */
function criarTrierFalso() {
  const estado = {
    produtos: [] as Array<Record<string, unknown>>,
    estoques: [] as Array<Record<string, unknown>>,
    vendas: [] as Array<Record<string, unknown>>,
    chamadas: [] as string[],
    urls: [] as string[],
  };
  const servidor = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://localhost');
    estado.chamadas.push(url.pathname);
    estado.urls.push(url.pathname + url.search);
    if (req.headers.authorization !== `Bearer ${TOKEN_BOM}`) {
      res.statusCode = 401;
      return void res.end('{"erro":"nao autorizado"}');
    }
    const pagina = (lista: unknown[]) => {
      const de = Number(url.searchParams.get('primeiroRegistro') ?? 0);
      const n = Number(url.searchParams.get('quantidadeRegistros') ?? 50);
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(lista.slice(de, de + n)));
    };
    const base = '/sgfpod1/rest/integracao';
    if (url.pathname === `${base}/produto/obter-v1`) {
      const codigos = url.searchParams.getAll('codigo').map(Number);
      return pagina(estado.produtos.filter((p) => codigos.length === 0 || codigos.includes(p.codigo as number)));
    }
    if (url.pathname === `${base}/estoque/obter-v1`) {
      const minimo = Number(url.searchParams.get('quantidadeEstoqueInicial') ?? -Infinity);
      return pagina(estado.estoques.filter((e) => (e.quantidadeEstoque as number) >= minimo));
    }
    if (url.pathname === `${base}/venda/obter-v1`) {
      const ini = Date.parse(url.searchParams.get('dataEmissaoInicial')!.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
      const fim = Date.parse(url.searchParams.get('dataEmissaoFinal')!.replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
      return pagina(estado.vendas.filter((v) => Date.parse(String(v.dataEmissao).replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) >= ini && Date.parse(String(v.dataEmissao).replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) <= fim));
    }
    res.statusCode = 404;
    res.end('nao existe');
  });
  return new Promise<{ url: string; estado: typeof estado; fechar: () => Promise<void> }>((resolve) =>
    servidor.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/sgfpod1`, estado, fechar: () => new Promise((r) => servidor.close(() => r())) })),
  );
}

const produto = (codigo: number, extra: Record<string, unknown> = {}) => ({ codigo, nome: `PRODUTO ${codigo}`, ativo: true, quantidadeEstoque: 10, valorCusto: 5, nomeLaboratorio: 'EMS', nomeGrupo: 'Genéricos', codigoGrupo: 30, codigoBarras: 7890000000000 + codigo, ...extra });
const estoque = (codigoProduto: number, extra: Record<string, unknown> = {}) => ({ codigoProduto, quantidadeEstoque: 10, valorCustoMedio: 4.5, dataUltimaEntrada: '2025-03-10T00:00:00-0300', valorUltimaEntrada: 4.8, ...extra });
const venda = (dataEmissao: string, codigos: number[], extra: Record<string, unknown> = {}) => ({ dataEmissao, numeroNota: 1, itens: codigos.map((c) => ({ codigoProduto: c, quantidadeProdutos: 1 })), ...extra });

describe('/api/estoque/trier', () => {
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
    trier.estado.produtos = [];
    trier.estado.estoques = [];
    trier.estado.vendas = [];
    trier.estado.chamadas = [];
    trier.estado.urls = [];
  });

  async function contexto() {
    const org = await criarOrganizacao();
    const admin = await criarAdmin(org.id);
    return { org, admin, token: gerarToken(admin) };
  }
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  const salvar = (token: string, corpo: Record<string, unknown> = {}) => request(app).put('/api/estoque/trier').set(auth(token)).send({ urlBase: trier.url, token: TOKEN_BOM, diasSemVenda: 90, ...corpo });
  const painel = (token: string) => request(app).get('/api/estoque').set(auth(token));

  it('só gerente acessa', async () => {
    const org = await criarOrganizacao();
    const func = await criarFuncionario(org.id);
    const res = await request(app).get('/api/estoque/trier').set(auth(gerarToken(func)));
    expect(res.status).toBe(403);
  });

  it('salva a conexão com o token cifrado e nunca o devolve', async () => {
    const { org, token } = await contexto();
    expect((await request(app).get('/api/estoque/trier').set(auth(token))).body).toMatchObject({ configurado: false, tokenSalvo: false, diasSemVenda: 90 });

    const res = await salvar(token, { urlBase: `${trier.url}/rest/` });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ configurado: true, tokenSalvo: true, urlBase: trier.url });
    expect(JSON.stringify(res.body)).not.toContain(TOKEN_BOM);

    const [linha] = await AppDataSource.query('SELECT token_cifrado FROM trier_conexoes WHERE organizacao_id = $1', [org.id]);
    expect(linha.token_cifrado).not.toContain(TOKEN_BOM);
    expect(linha.token_cifrado).toMatch(/^v1\./);

    // atualizar sem token mantém o que estava salvo
    const mantem = await request(app).put('/api/estoque/trier').set(auth(token)).send({ urlBase: trier.url, diasSemVenda: 60 });
    expect(mantem.body).toMatchObject({ tokenSalvo: true, diasSemVenda: 60 });
    trier.estado.produtos = [produto(1)];
    expect((await request(app).post('/api/estoque/trier/testar').set(auth(token)).send({})).body.ok).toBe(true);
  });

  it('exige o token na primeira vez e valida os dias', async () => {
    const { token } = await contexto();
    expect((await request(app).put('/api/estoque/trier').set(auth(token)).send({ urlBase: trier.url, diasSemVenda: 90 })).status).toBe(422);
    expect((await salvar(token, { diasSemVenda: 3 })).status).toBe(422);
    expect((await salvar(token, { urlBase: 'http://usuario:senha@10.0.0.1:4647/sgfpod1' })).status).toBe(422);
  });

  it('testar conexão: funciona com token certo e explica o erro com token errado ou endereço fora do ar', async () => {
    const { token } = await contexto();
    trier.estado.produtos = [produto(1, { nome: 'DIPIRONA 500MG' })];
    const ok = await request(app).post('/api/estoque/trier/testar').set(auth(token)).send({ urlBase: trier.url, token: TOKEN_BOM });
    expect(ok.body).toMatchObject({ ok: true, produtoExemplo: 'DIPIRONA 500MG' });

    const ruim = await request(app).post('/api/estoque/trier/testar').set(auth(token)).send({ urlBase: trier.url, token: 'errado' });
    expect(ruim.status).toBe(200);
    expect(ruim.body).toMatchObject({ ok: false });
    expect(ruim.body.mensagem).toMatch(/recusou o token/);

    const fora = await request(app).post('/api/estoque/trier/testar').set(auth(token)).send({ urlBase: 'http://127.0.0.1:1/sgfpod1', token: TOKEN_BOM });
    expect(fora.body.ok).toBe(false);
    expect(fora.body.mensagem).toMatch(/conectar/);

    expect((await request(app).post('/api/estoque/trier/testar').set(auth(token)).send({})).status).toBe(422);
  });

  it('sincroniza: parado = com estoque e sem venda no período (devolução não conta como venda)', async () => {
    const { org, admin, token } = await contexto();
    trier.estado.produtos = [produto(1), produto(2), produto(3, { quantidadeEstoque: 0 }), produto(4), produto(5, { ativo: false })];
    trier.estado.estoques = [estoque(1), estoque(2), estoque(4, { quantidadeEstoque: 7, valorCustoMedio: 10, valorUltimaEntrada: 9 })];
    trier.estado.vendas = [
      venda(diasAtras(3), [1]), // produto 1 vendeu → não é parado
      venda(diasAtras(10), [4], { tipoCancelamento: 'D' }), // só uma devolução do 4 → continua parado
      venda(diasAtras(200), [2]), // vendeu, mas há muito tempo → parado
      venda(diasAtras(40), [999]), // produto que nem está no cadastro
    ];
    await salvar(token);

    const estado = await EstoqueTrierService.sincronizarAguardando(org.id, admin.id);
    expect(estado).toMatchObject({ situacao: 'CONCLUIDA', progresso: 100, erro: null });

    const { body } = await painel(token);
    const codigos = body.produtos.map((p: { codigoTrier: string }) => p.codigoTrier).sort();
    expect(codigos).toEqual(['2', '4']);
    const p4 = body.produtos.find((p: { codigoTrier: string }) => p.codigoTrier === '4');
    expect(p4).toMatchObject({ produto: 'PRODUTO 4', laboratorio: 'EMS', grupo: 'Genéricos', saldo: 7, custoUnitario: 5, valorTotal: 35, ativo: true }); // custo = cadastro (valorCusto), não a última entrada (9)
    const p2 = body.produtos.find((p: { codigoTrier: string }) => p.codigoTrier === '2');
    expect(p2).toMatchObject({ saldo: 10, custoUnitario: 5, valorTotal: 50, dataUltimaEntrada: '2025-03-10', precoUltimaCompra: 4.8, codigoBarras: '7890000000002' });

    expect(body.importacoes[0].nomeArquivo).toMatch(/^Trier \(API\) — sem venda há 90 dias/);
    const conexao = (await request(app).get('/api/estoque/trier').set(auth(token))).body;
    expect(conexao.ultimoResultado).toMatchObject({ ok: true, parados: 2, comEstoque: 3, vendasLidas: 3, novos: 2, ignoradosRecentes: 0 });
    // lê o cadastro só dos produtos com saldo (por lote de códigos), nunca o catálogo inteiro
    const consultasDeProduto = trier.estado.urls.filter((u) => u.includes('/produto/obter-v1'));
    expect(consultasDeProduto.length).toBeGreaterThan(0);
    expect(consultasDeProduto.every((u) => u.includes('codigo='))).toBe(true);
    expect(conexao.ultimaSincronizacaoEm).not.toBeNull();
  });

  it('o que chegou há poucos dias não é parado, mesmo sem venda', async () => {
    const { org, admin, token } = await contexto();
    const dias = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10) + 'T00:00:00-0300';
    trier.estado.produtos = [produto(1), produto(2), produto(3)];
    trier.estado.estoques = [estoque(1, { dataUltimaEntrada: dias(5) }), estoque(2, { dataUltimaEntrada: dias(45) }), estoque(3, { dataUltimaEntrada: null })];
    trier.estado.vendas = [venda(diasAtras(2), [999])];
    expect((await salvar(token)).body.diasEntradaRecente).toBe(0); // padrão: não ignora ninguém (igual ao relatório do Trier)
    await salvar(token, { diasEntradaRecente: 30 });
    await EstoqueTrierService.sincronizarAguardando(org.id, admin.id);

    const { body } = await painel(token);
    expect(body.produtos.map((p: { codigoTrier: string }) => p.codigoTrier).sort()).toEqual(['2', '3']);
    const resultado = (await request(app).get('/api/estoque/trier').set(auth(token))).body;
    expect(resultado.diasEntradaRecente).toBe(30);
    expect(resultado.ultimoResultado).toMatchObject({ parados: 2, ignoradosRecentes: 1 });
    expect(resultado.ultimoResultado.mensagem).toMatch(/1 ficaram de fora/);

    // com 0 dias, tudo que não vendeu entra
    await salvar(token, { diasEntradaRecente: 0 });
    await EstoqueTrierService.sincronizarAguardando(org.id, admin.id);
    expect((await painel(token)).body.produtos.filter((p: { ativo: boolean }) => p.ativo)).toHaveLength(3);
  });

  it('segunda sincronização: quem vendeu sai da lista mas mantém o plano de ação; nada de duplicar', async () => {
    const { org, admin, token } = await contexto();
    trier.estado.produtos = [produto(1), produto(2)];
    trier.estado.estoques = [estoque(1), estoque(2)];
    trier.estado.vendas = [venda(diasAtras(5), [999])];
    await salvar(token);
    await EstoqueTrierService.sincronizarAguardando(org.id, admin.id);

    const { body: antes } = await painel(token);
    expect(antes.produtos).toHaveLength(2);
    const p1 = antes.produtos.find((p: { codigoTrier: string }) => p.codigoTrier === '1');
    await request(app).patch(`/api/estoque/produtos/${p1.id}`).set(auth(token)).send({ observacoes: 'Falar com o fornecedor', statusAcao: 'EM_ANDAMENTO' });

    trier.estado.vendas = [venda(diasAtras(2), [1]), venda(diasAtras(5), [999])]; // o 1 vendeu
    await EstoqueTrierService.sincronizarAguardando(org.id, admin.id);

    const { body: depois } = await painel(token);
    expect(depois.produtos).toHaveLength(2);
    const novo1 = depois.produtos.find((p: { codigoTrier: string }) => p.codigoTrier === '1');
    expect(novo1).toMatchObject({ ativo: false, observacoes: 'Falar com o fornecedor', statusAcao: 'EM_ANDAMENTO' });
    expect(depois.produtos.find((p: { codigoTrier: string }) => p.codigoTrier === '2').ativo).toBe(true);
    const resultado = (await request(app).get('/api/estoque/trier').set(auth(token))).body.ultimoResultado;
    expect(resultado).toMatchObject({ ok: true, parados: 1, atualizados: 1, saiuDoRelatorio: 1 });
  });

  it('se o Trier não devolve nenhuma venda, aborta sem mexer no que já existe', async () => {
    const { org, admin, token } = await contexto();
    trier.estado.produtos = [produto(1)];
    trier.estado.estoques = [estoque(1)];
    trier.estado.vendas = [venda(diasAtras(5), [999])];
    await salvar(token);
    await EstoqueTrierService.sincronizarAguardando(org.id, admin.id);

    trier.estado.vendas = [];
    const estado = await EstoqueTrierService.sincronizarAguardando(org.id, admin.id);
    expect(estado.situacao).toBe('ERRO');
    expect(estado.erro).toMatch(/nenhuma venda/);
    const { body } = await painel(token);
    expect(body.produtos).toHaveLength(1);
    expect(body.produtos[0].ativo).toBe(true);
    expect((await request(app).get('/api/estoque/trier').set(auth(token))).body.ultimoResultado).toMatchObject({ ok: false });
  });

  it('token revogado na Trier: erro claro e nada gravado', async () => {
    const { org, admin, token } = await contexto();
    await salvar(token, { token: 'token-velho' });
    const estado = await EstoqueTrierService.sincronizarAguardando(org.id, admin.id);
    expect(estado.situacao).toBe('ERRO');
    expect(estado.erro).toMatch(/recusou o token/);
    expect((await painel(token)).body.produtos).toHaveLength(0);
  });

  it('POST /sincronizar responde 202, roda em segundo plano e não deixa duas ao mesmo tempo', async () => {
    const { token } = await contexto();
    trier.estado.produtos = [produto(1)];
    trier.estado.estoques = [estoque(1)];
    trier.estado.vendas = [venda(diasAtras(5), [999])];
    await salvar(token);

    const inicio = await request(app).post('/api/estoque/trier/sincronizar').set(auth(token));
    expect(inicio.status).toBe(202);
    expect(inicio.body.situacao).toBe('RODANDO');
    const segunda = await request(app).post('/api/estoque/trier/sincronizar').set(auth(token));
    expect(segunda.status).toBe(409);

    let estado = inicio.body;
    for (let i = 0; i < 100 && estado.situacao === 'RODANDO'; i++) {
      await new Promise((r) => setTimeout(r, 50));
      estado = (await request(app).get('/api/estoque/trier').set(auth(token))).body.estado;
    }
    expect(estado.situacao).toBe('CONCLUIDA');
  });

  it('sem conexão configurada, sincronizar pede a configuração', async () => {
    const { token } = await contexto();
    const res = await request(app).post('/api/estoque/trier/sincronizar').set(auth(token));
    expect(res.status).toBe(422);
    expect(res.body.message ?? res.body.error).toMatch(/Configure/);
  });

  describe('lista para a tela Preço de venda', () => {
    const buscar = async (token: string, corpo: Record<string, unknown> = {}) => {
      const inicio = await request(app).post('/api/estoque/trier/preco-venda').set(auth(token)).send(corpo);
      let estado = inicio.body;
      for (let i = 0; i < 100 && estado.situacao === 'RODANDO'; i++) {
        await new Promise((r) => setTimeout(r, 50));
        estado = (await request(app).get('/api/estoque/trier/preco-venda').set(auth(token))).body;
      }
      return { inicio, estado };
    };

    it('traz o que tem estoque e o que só vendeu, com custo, preço atual e quantidade vendida (devolução não conta)', async () => {
      const { token } = await contexto();
      trier.estado.produtos = [
        produto(1, { nome: 'DIPIRONA 500MG', valorCusto: 3.5, valorVenda: 6.9, nomeLaboratorio: 'EMS', nomeGrupo: 'Genéricos' }),
        produto(2, { nome: 'SEM ESTOQUE MAS VENDEU', valorCusto: 2, valorVenda: 4 }),
        produto(3, { nome: 'NEM ESTOQUE NEM VENDA' }),
      ];
      trier.estado.estoques = [estoque(1, { quantidadeEstoque: 8 })];
      trier.estado.vendas = [
        { dataEmissao: diasAtras(5), numeroNota: 1, itens: [{ codigoProduto: 1, quantidadeProdutos: 3 }, { codigoProduto: 2, quantidadeProdutos: 2 }] },
        { dataEmissao: diasAtras(6), numeroNota: 2, itens: [{ codigoProduto: 1, quantidadeProdutos: 4 }] },
        { dataEmissao: diasAtras(4), numeroNota: 3, tipoCancelamento: 'DEVOLUCAO', itens: [{ codigoProduto: 1, quantidadeProdutos: 100 }] },
      ];
      await salvar(token);

      const { inicio, estado } = await buscar(token, { diasVendas: 30 });
      expect(inicio.status).toBe(202);
      expect(estado).toMatchObject({ situacao: 'CONCLUIDA', total: 2, diasVendas: 30 });

      const res = await request(app).get('/api/estoque/trier/preco-venda/lista').set(auth(token));
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ diasVendas: 30, comEstoque: 1, soVendidos: 1 });
      expect(res.body.produtos).toEqual([
        { codigo: '1', ean: '7890000000001', descricao: 'DIPIRONA 500MG', grupo: 'Genéricos', fabricante: 'EMS', custo: 3.5, preco: 6.9, estoque: 8, vendas: 7 },
        expect.objectContaining({ codigo: '2', descricao: 'SEM ESTOQUE MAS VENDEU', custo: 2, preco: 4, estoque: 0, vendas: 2 }),
      ]);
      expect(JSON.stringify(res.body)).not.toContain(TOKEN_BOM);
    });

    it('sem ler vendas (0 dias) só lista o que tem estoque e não chama a API de vendas', async () => {
      const { token } = await contexto();
      trier.estado.produtos = [produto(1), produto(2)];
      trier.estado.estoques = [estoque(1)];
      await salvar(token);

      const { estado } = await buscar(token, { diasVendas: 0 });
      expect(estado.situacao).toBe('CONCLUIDA');
      expect(trier.estado.chamadas.some((c) => c.endsWith('/venda/obter-v1'))).toBe(false);
      const lista = (await request(app).get('/api/estoque/trier/preco-venda/lista').set(auth(token))).body;
      expect(lista.produtos).toHaveLength(1);
      expect(lista.produtos[0].vendas).toBeNull();
    });

    it('se o Trier não devolve venda nenhuma, falha com explicação e não deixa lista', async () => {
      const { token } = await contexto();
      trier.estado.produtos = [produto(1)];
      trier.estado.estoques = [estoque(1)];
      await salvar(token);

      const { estado } = await buscar(token);
      expect(estado.situacao).toBe('ERRO');
      expect(estado.erro).toMatch(/nenhuma venda/);
      expect((await request(app).get('/api/estoque/trier/preco-venda/lista').set(auth(token))).status).toBe(404);
    });

    it('token recusado pelo Trier vira erro claro; sem conexão pede configuração; só gerente acessa; não roda duas ao mesmo tempo', async () => {
      const { token } = await contexto();
      expect((await request(app).post('/api/estoque/trier/preco-venda').set(auth(token)).send({})).status).toBe(422);

      trier.estado.produtos = [produto(1)];
      trier.estado.estoques = [estoque(1)];
      trier.estado.vendas = [venda(diasAtras(2), [1])];
      await salvar(token, { token: 'errado' });
      const { estado } = await buscar(token);
      expect(estado.situacao).toBe('ERRO');
      expect(estado.erro).toMatch(/recusou o token/);

      await salvar(token);
      const primeira = await request(app).post('/api/estoque/trier/preco-venda').set(auth(token)).send({});
      expect(primeira.status).toBe(202);
      expect((await request(app).post('/api/estoque/trier/preco-venda').set(auth(token)).send({})).status).toBe(409);

      const org = await criarOrganizacao();
      const func = await criarFuncionario(org.id);
      expect((await request(app).get('/api/estoque/trier/preco-venda/lista').set(auth(gerarToken(func)))).status).toBe(403);
      expect((await request(app).post('/api/estoque/trier/preco-venda').set(auth(token)).send({ diasVendas: 999 })).status).toBe(422);
    });
  });
});
