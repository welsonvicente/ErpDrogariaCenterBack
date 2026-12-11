import { logger } from '../config/logger';
import { DIAS_ENTRADA_RECENTE_PADRAO, DIAS_SEM_VENDA_PADRAO, SalvarConexaoTrierDTO, TestarConexaoTrierDTO } from '../dtos/trier.dto';
import { LinhaImportacaoDTO, LIMITE_LINHAS_IMPORTACAO } from '../dtos/estoque.dto';
import { ModoImportacaoEstoque } from '../models/EstoqueImportacao';
import { ResultadoSincronizacaoTrier, TrierConexao } from '../models/TrierConexao';
import { AppDataSource } from '../config/data-source';
import { AppError } from '../utils/AppError';
import { cifrar, decifrar } from '../utils/cifra';
import { ClienteTrier, ErroTrier, isoBrasilia, normalizarUrlBase, OpcoesClienteTrier } from '../utils/trier/cliente';
import { AutorEstoque, EstoqueService } from './EstoqueService';

const repo = () => AppDataSource.getRepository(TrierConexao);

/** O que a API devolve (só os campos que usamos). Tudo opcional: a doc nem sempre garante. */
export interface ProdutoTrier {
  codigo?: number;
  nome?: string;
  codigoBarras?: number | null;
  nomeLaboratorio?: string | null;
  codigoGrupo?: number | string | null;
  nomeGrupo?: string | null;
  valorCusto?: number | null;
  valorVenda?: number | null;
  valorCustoMedio?: number | null;
  quantidadeEstoque?: number | null;
  ativo?: boolean;
}
export interface EstoqueTrier {
  codigoProduto?: number;
  quantidadeEstoque?: number | null;
  valorCustoMedio?: number | null;
  dataUltimaEntrada?: string | null;
  valorUltimaEntrada?: number | null;
}
interface VendaTrier {
  dataEmissao?: string;
  tipoCancelamento?: string | null;
  itens?: Array<{ codigoProduto?: number; quantidadeProdutos?: number }>;
}

export type SituacaoSincronizacao = 'OCIOSA' | 'RODANDO' | 'CONCLUIDA' | 'ERRO';

export interface EstadoSincronizacao {
  situacao: SituacaoSincronizacao;
  etapa: string | null;
  /** 0–100 aproximado. */
  progresso: number;
  iniciadaEm: string | null;
  terminouEm: string | null;
  erro: string | null;
}

const ESTADO_OCIOSO: EstadoSincronizacao = { situacao: 'OCIOSA', etapa: null, progresso: 0, iniciadaEm: null, terminouEm: null, erro: null };

/** Janela de vendas por consulta: pequena, para o servidor da loja responder rápido e a paginação não crescer demais. */
const DIAS_POR_JANELA_DE_VENDAS = 7;
const REGISTROS_POR_PAGINA = 500;
/** Códigos por consulta de cadastro (parâmetro `codigo` repetido). */
const PRODUTOS_POR_CONSULTA = 100;

/** O que define "parado". */
interface RegrasParado {
  diasSemVenda: number;
  diasEntradaRecente: number;
}
const VENDAS_POR_PAGINA = 200;

const dataIso = (valor: string | null | undefined): string | null => (valor && /^\d{4}-\d{2}-\d{2}/.test(valor) ? valor.slice(0, 10) : null);
const numero = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const arred = (v: number, casas: number) => Math.round(v * 10 ** casas) / 10 ** casas;

export class EstoqueTrierService {
  /** Ajustes do cliente (os testes encurtam as esperas). */
  static opcoesCliente: Partial<OpcoesClienteTrier> = {};

  private static estados = new Map<string, EstadoSincronizacao>();

  // ------------------------------------------------------------- configuração

  static async obterConexao(organizacaoId: string) {
    const conexao = await repo().findOne({ where: { organizacaoId } });
    return {
      configurado: !!conexao,
      urlBase: conexao?.urlBase ?? null,
      tokenSalvo: !!conexao?.tokenCifrado,
      diasSemVenda: conexao?.diasSemVenda ?? DIAS_SEM_VENDA_PADRAO,
      diasEntradaRecente: conexao?.diasEntradaRecente ?? DIAS_ENTRADA_RECENTE_PADRAO,
      ultimaSincronizacaoEm: conexao?.ultimaSincronizacaoEm?.toISOString() ?? null,
      ultimoResultado: conexao?.ultimoResultado ?? null,
      estado: this.estados.get(organizacaoId) ?? ESTADO_OCIOSO,
    };
  }

  static async salvarConexao(organizacaoId: string, dados: SalvarConexaoTrierDTO) {
    let urlBase: string;
    try {
      urlBase = normalizarUrlBase(dados.urlBase);
    } catch (erro) {
      throw new AppError((erro as Error).message, 422);
    }
    const existente = await repo().findOne({ where: { organizacaoId } });
    if (!existente && !dados.token) throw new AppError('Informe o token fornecido pela Trier.', 422);
    const conexao = existente ?? repo().create({ organizacaoId });
    conexao.urlBase = urlBase;
    conexao.diasSemVenda = dados.diasSemVenda;
    conexao.diasEntradaRecente = dados.diasEntradaRecente;
    if (dados.token) conexao.tokenCifrado = cifrar(dados.token);
    await repo().save(conexao);
    return this.obterConexao(organizacaoId);
  }

  static async removerConexao(organizacaoId: string) {
    if (this.estados.get(organizacaoId)?.situacao === 'RODANDO') throw AppError.conflict('Há uma sincronização em andamento; espere terminar.');
    await repo().delete({ organizacaoId });
    this.estados.delete(organizacaoId);
  }

  /** Cliente da conexão salva, com as substituições pedidas (para testar antes de salvar). Também usado pelo Conciliador. */
  static async clienteDe(organizacaoId: string, sobrescrever: TestarConexaoTrierDTO = {}) {
    const salva = await repo().findOne({ where: { organizacaoId } });
    const urlBase = sobrescrever.urlBase ?? salva?.urlBase;
    let token = sobrescrever.token;
    if (!token && salva?.tokenCifrado) {
      try {
        token = decifrar(salva.tokenCifrado);
      } catch {
        throw new AppError('Não foi possível ler o token salvo (a chave de cifra mudou). Informe o token de novo.', 422);
      }
    }
    if (!urlBase || !token) throw new AppError('Configure o endereço do servidor e o token do Trier primeiro.', 422);
    try {
      return {
        cliente: new ClienteTrier({ urlBase, token, ...this.opcoesCliente }),
        regras: { diasSemVenda: salva?.diasSemVenda ?? DIAS_SEM_VENDA_PADRAO, diasEntradaRecente: salva?.diasEntradaRecente ?? DIAS_ENTRADA_RECENTE_PADRAO } as RegrasParado,
      };
    } catch (erro) {
      throw new AppError((erro as Error).message, 422);
    }
  }

  /** Faz uma consulta mínima (1 produto) só para ver se a URL e o token funcionam. Nunca lança por falha do Trier: devolve o motivo. */
  static async testarConexao(organizacaoId: string, dados: TestarConexaoTrierDTO) {
    const { cliente } = await this.clienteDe(organizacaoId, dados);
    const inicio = Date.now();
    try {
      const resposta = await cliente.obter<ProdutoTrier[]>('/integracao/produto/obter-v1', { primeiroRegistro: 0, quantidadeRegistros: 1, ativo: true });
      const amostra = Array.isArray(resposta) ? resposta[0] : undefined;
      return { ok: true, mensagem: 'Conexão com o Trier funcionando.', produtoExemplo: amostra?.nome ?? null, tempoMs: Date.now() - inicio };
    } catch (erro) {
      return { ok: false, mensagem: erro instanceof ErroTrier ? erro.message : 'Falha ao consultar o Trier.', produtoExemplo: null, tempoMs: Date.now() - inicio };
    }
  }

  // ------------------------------------------------------------ sincronização

  /** Dispara em segundo plano (pode levar minutos); quem chama acompanha por `obterConexao().estado`. */
  static async iniciarSincronizacao(organizacaoId: string, usuarioId: string): Promise<EstadoSincronizacao> {
    if (this.estados.get(organizacaoId)?.situacao === 'RODANDO') throw AppError.conflict('Já existe uma sincronização em andamento.');
    const { cliente, regras } = await this.clienteDe(organizacaoId);
    const autor = await EstoqueService.autorDe(organizacaoId, usuarioId);

    const estado: EstadoSincronizacao = { situacao: 'RODANDO', etapa: 'Começando', progresso: 0, iniciadaEm: new Date().toISOString(), terminouEm: null, erro: null };
    this.estados.set(organizacaoId, estado);
    void this.executar(organizacaoId, autor, cliente, regras, estado);
    return { ...estado };
  }

  /** Para testes: dispara e espera terminar. */
  static async sincronizarAguardando(organizacaoId: string, usuarioId: string): Promise<EstadoSincronizacao> {
    if (this.estados.get(organizacaoId)?.situacao === 'RODANDO') throw AppError.conflict('Já existe uma sincronização em andamento.');
    const { cliente, regras } = await this.clienteDe(organizacaoId);
    const autor = await EstoqueService.autorDe(organizacaoId, usuarioId);
    const estado: EstadoSincronizacao = { situacao: 'RODANDO', etapa: 'Começando', progresso: 0, iniciadaEm: new Date().toISOString(), terminouEm: null, erro: null };
    this.estados.set(organizacaoId, estado);
    await this.executar(organizacaoId, autor, cliente, regras, estado);
    return { ...estado };
  }

  private static async executar(organizacaoId: string, autor: AutorEstoque, cliente: ClienteTrier, regras: RegrasParado, estado: EstadoSincronizacao) {
    const inicio = Date.now();
    const etapa = (texto: string, progresso: number) => {
      estado.etapa = texto;
      estado.progresso = Math.max(estado.progresso, Math.min(99, Math.round(progresso)));
    };
    try {
      const resultado = await this.sincronizar(organizacaoId, autor, cliente, regras, etapa);
      resultado.duracaoSegundos = Math.round((Date.now() - inicio) / 1000);
      estado.situacao = 'CONCLUIDA';
      estado.etapa = 'Concluída';
      estado.progresso = 100;
      await this.guardarResultado(organizacaoId, resultado);
    } catch (erro) {
      const mensagem = erro instanceof AppError || erro instanceof ErroTrier ? erro.message : 'Erro inesperado ao sincronizar com o Trier.';
      if (!(erro instanceof AppError) && !(erro instanceof ErroTrier)) logger.error('Falha inesperada na sincronização com o Trier', { erro, organizacaoId });
      else logger.warn('Sincronização com o Trier não concluída', { organizacaoId, motivo: mensagem });
      estado.situacao = 'ERRO';
      estado.erro = mensagem;
      await this.guardarResultado(organizacaoId, { ok: false, mensagem, em: new Date().toISOString(), diasSemVenda: regras.diasSemVenda, duracaoSegundos: Math.round((Date.now() - inicio) / 1000) });
    } finally {
      estado.terminouEm = new Date().toISOString();
    }
  }

  private static async guardarResultado(organizacaoId: string, resultado: ResultadoSincronizacaoTrier) {
    await repo().update({ organizacaoId }, { ultimaSincronizacaoEm: new Date(), ultimoResultado: resultado });
  }

  // ---------------------------------------------- leituras compartilhadas (Estoque parado e Preço de venda)

  /** Produtos ativos com saldo > 0, por código. O cadastro tem dezenas de milhares de itens e só uns milhares com saldo: começa-se pelo estoque. */
  static async lerEstoque(cliente: ClienteTrier, etapa: (t: string, p: number) => void): Promise<Map<number, EstoqueTrier>> {
    etapa('Lendo o estoque', 2);
    const estoques = await cliente.todos<EstoqueTrier>('/integracao/estoque/obter-v1', { ativo: true, quantidadeEstoqueInicial: 1 }, REGISTROS_POR_PAGINA);
    const porCodigo = new Map<number, EstoqueTrier>();
    for (const e of estoques) if (typeof e.codigoProduto === 'number' && (numero(e.quantidadeEstoque) ?? 0) > 0) porCodigo.set(e.codigoProduto, e);
    return porCodigo;
  }

  /** Cadastro dos códigos pedidos (em lotes; o parâmetro `codigo` repetido é o que a API aceita). Só ativos. */
  static async lerCadastro(cliente: ClienteTrier, codigos: number[], etapa: (t: string, p: number) => void, progressoInicial: number, faixa: number): Promise<Map<number, ProdutoTrier>> {
    const pedidos = new Set(codigos);
    const porCodigo = new Map<number, ProdutoTrier>();
    for (let i = 0; i < codigos.length; i += PRODUTOS_POR_CONSULTA) {
      etapa(`Lendo o cadastro dos produtos (${Math.min(i + PRODUTOS_POR_CONSULTA, codigos.length)} de ${codigos.length})`, progressoInicial + (faixa * i) / Math.max(1, codigos.length));
      const lote = codigos.slice(i, i + PRODUTOS_POR_CONSULTA);
      for (const p of await cliente.todos<ProdutoTrier>('/integracao/produto/obter-v1', { codigo: lote, ativo: true }, REGISTROS_POR_PAGINA)) {
        if (typeof p.codigo === 'number' && p.ativo !== false && pedidos.has(p.codigo)) porCodigo.set(p.codigo, p);
      }
    }
    return porCodigo;
  }

  /**
   * Quantidade vendida por produto nos últimos `dias` dias, lida em janelas de 7 dias. Devolução/estorno (tipoCancelamento) não conta.
   * Um produto vendido aparece no mapa mesmo que a soma seja 0. Qualquer falha de leitura propaga: quem chama não grava nada.
   */
  static async lerVendas(cliente: ClienteTrier, dias: number, etapa: (t: string, p: number) => void, progressoInicial: number, faixa: number): Promise<{ quantidades: Map<number, number>; vendasLidas: number }> {
    const hoje = new Date();
    const inicioPeriodo = new Date(hoje.getTime() - dias * 86_400_000);
    const janelas: Array<{ de: Date; ate: Date }> = [];
    for (let de = new Date(inicioPeriodo); de < hoje; de = new Date(de.getTime() + DIAS_POR_JANELA_DE_VENDAS * 86_400_000)) {
      janelas.push({ de, ate: new Date(Math.min(de.getTime() + DIAS_POR_JANELA_DE_VENDAS * 86_400_000, hoje.getTime())) });
    }
    const quantidades = new Map<number, number>();
    let vendasLidas = 0;
    for (let i = 0; i < janelas.length; i++) {
      etapa(`Lendo vendas (${i + 1} de ${janelas.length} semanas)`, progressoInicial + (faixa * i) / janelas.length);
      const { de, ate } = janelas[i];
      for await (const pagina of cliente.paginas<VendaTrier>('/integracao/venda/obter-v1', { dataEmissaoInicial: isoBrasilia(de), dataEmissaoFinal: isoBrasilia(ate) }, VENDAS_POR_PAGINA)) {
        for (const venda of pagina) {
          vendasLidas++;
          if (venda.tipoCancelamento) continue; // devolução/estorno não é venda
          for (const item of venda.itens ?? []) {
            if (typeof item.codigoProduto !== 'number') continue;
            quantidades.set(item.codigoProduto, (quantidades.get(item.codigoProduto) ?? 0) + (numero(item.quantidadeProdutos) ?? 0));
          }
        }
      }
    }
    return { quantidades, vendasLidas };
  }

  /**
   * O coração: monta a lista de "parados" a partir da API e entrega ao mesmo caminho da importação do relatório.
   * Parado = tem saldo em estoque, nenhuma venda (sem devolução/estorno) nos últimos `diasSemVenda` dias e a última
   * entrada NÃO é recente (o que chegou há poucos dias ainda não teve tempo de vender).
   * Qualquer falha ao ler vendas ABORTA tudo antes de gravar: uma leitura incompleta marcaria como parado o que vendeu.
   */
  private static async sincronizar(organizacaoId: string, autor: AutorEstoque, cliente: ClienteTrier, regras: RegrasParado, etapa: (t: string, p: number) => void): Promise<ResultadoSincronizacaoTrier> {
    const { diasSemVenda, diasEntradaRecente } = regras;

    const estoquePorCodigo = await this.lerEstoque(cliente, etapa);
    const porCodigo = await this.lerCadastro(cliente, [...estoquePorCodigo.keys()], etapa, 4, 14);
    const comEstoque = [...porCodigo.values()];

    const hoje = new Date();
    const { quantidades: vendidos, vendasLidas } = await this.lerVendas(cliente, diasSemVenda, etapa, 20, 70);
    if (vendasLidas === 0) {
      throw new AppError(`O Trier não devolveu nenhuma venda dos últimos ${diasSemVenda} dias. Sem as vendas não dá para saber o que está parado, então nada foi alterado. Confira o servidor e o token.`, 422);
    }

    etapa('Montando a lista de parados', 92);
    const limiteRecente = hoje.getTime() - diasEntradaRecente * 86_400_000;
    const linhas: LinhaImportacaoDTO[] = [];
    let ignoradosRecentes = 0;
    for (const p of comEstoque) {
      if (vendidos.has(p.codigo!)) continue;
      const estoque = estoquePorCodigo.get(p.codigo!);
      const entrada = dataIso(estoque?.dataUltimaEntrada);
      if (entrada && diasEntradaRecente > 0 && Date.parse(`${entrada}T12:00:00-03:00`) > limiteRecente) {
        ignoradosRecentes++;
        continue;
      }
      const saldo = numero(estoque?.quantidadeEstoque) ?? 0;
      // "Custo Cad. Produtos" do relatório do Trier = `valorCusto` do cadastro (por unidade). NÃO usar `valorUltimaEntrada`:
      // às vezes vem por caixa/embalagem (ex.: 249,57 para um item de custo 7,37) e infla o capital parado.
      const custo = numero(p.valorCusto) ?? numero(p.valorCustoMedio) ?? numero(estoque?.valorCustoMedio);
      linhas.push({
        codigoTrier: String(p.codigo),
        codigoBarras: p.codigoBarras ? String(p.codigoBarras) : null,
        produto: (p.nome ?? `Produto ${p.codigo}`).trim().slice(0, 255),
        laboratorio: p.nomeLaboratorio?.trim() ? p.nomeLaboratorio.trim().slice(0, 200) : null,
        grupo: p.nomeGrupo?.trim() ? p.nomeGrupo.trim().slice(0, 200) : p.codigoGrupo != null ? String(p.codigoGrupo) : null,
        fornecedor: null,
        estoqueMinimo: null,
        demanda: null,
        saldo,
        custoUnitario: custo,
        valorTotal: custo !== null ? arred(saldo * custo, 2) : null,
        dataUltimaEntrada: entrada,
        qtdUltimaCompra: null,
        precoUltimaCompra: numero(estoque?.valorUltimaEntrada),
        // preço de venda do cadastro do Trier (alimenta o preço de antes do cartaz de oferta)
        precoVenda: numero(p.valorVenda),
      });
    }
    if (linhas.length === 0) {
      throw new AppError(`Nenhum produto com estoque ficou ${diasSemVenda} dias sem vender (fora os que chegaram há menos de ${diasEntradaRecente} dias). Nada foi alterado.`, 422);
    }
    if (linhas.length > LIMITE_LINHAS_IMPORTACAO) {
      throw new AppError(`${linhas.length} produtos parados passam do limite de ${LIMITE_LINHAS_IMPORTACAO} por importação. Aumente os dias sem venda.`, 422);
    }

    etapa('Gravando no Estoque parado', 96);
    const importacao = await EstoqueService.importar(organizacaoId, autor, {
      nomeArquivo: `Trier (API) — sem venda há ${diasSemVenda} dias — ${new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' })}`,
      modo: ModoImportacaoEstoque.ATUALIZAR,
      totalLinhasLidas: linhas.length,
      linhas,
    });
    const resumo = (importacao.resumo ?? {}) as { novos?: number; atualizados?: number; saiuDoRelatorio?: number };

    return {
      ok: true,
      mensagem: `${linhas.length} produtos parados (sem venda há ${diasSemVenda} dias${ignoradosRecentes ? `; ${ignoradosRecentes} ficaram de fora por terem chegado há menos de ${diasEntradaRecente} dias` : ''}).`,
      em: new Date().toISOString(),
      importacaoId: importacao.id,
      comEstoque: comEstoque.length,
      parados: linhas.length,
      ignoradosRecentes,
      vendasLidas,
      novos: resumo.novos ?? 0,
      atualizados: resumo.atualizados ?? 0,
      saiuDoRelatorio: resumo.saiuDoRelatorio ?? 0,
      diasSemVenda,
    };
  }
}
