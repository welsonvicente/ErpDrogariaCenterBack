import { logger } from '../config/logger';
import { AppError } from '../utils/AppError';
import { ClienteTrier, ErroTrier } from '../utils/trier/cliente';
import { EstoqueTrierService } from './EstoqueTrierService';

/** Janela de vendas usada para ordenar o que mais pesa no lucro. 0 = não ler vendas (bem mais rápido). */
export const DIAS_VENDAS_PADRAO = 90;
export const DIAS_VENDAS_MAX = 365;

/** Uma linha da lista de preços, no formato que a ferramenta "Preço de venda" lê de uma planilha. */
export interface ProdutoPrecoVenda {
  codigo: string;
  ean: string;
  descricao: string;
  grupo: string;
  fabricante: string;
  /** "Custo Cad. Produtos" do Trier (por unidade). */
  custo: number | null;
  /** Preço de venda cadastrado hoje. */
  preco: number | null;
  estoque: number;
  /** Unidades vendidas nos últimos `diasVendas` dias (devoluções fora). null = vendas não lidas. */
  vendas: number | null;
}

export interface ListaPrecoVenda {
  geradaEm: string;
  diasVendas: number;
  /** Itens com saldo em estoque (os que existem na loja hoje). */
  comEstoque: number;
  /** Itens sem saldo que venderam no período (continuam sendo precificados). */
  soVendidos: number;
  produtos: ProdutoPrecoVenda[];
}

export type SituacaoListaPreco = 'OCIOSA' | 'RODANDO' | 'CONCLUIDA' | 'ERRO';

export interface EstadoListaPreco {
  situacao: SituacaoListaPreco;
  etapa: string | null;
  progresso: number;
  iniciadaEm: string | null;
  terminouEm: string | null;
  erro: string | null;
}

const OCIOSO: EstadoListaPreco = { situacao: 'OCIOSA', etapa: null, progresso: 0, iniciadaEm: null, terminouEm: null, erro: null };

const numero = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * Lista de produtos direto do Trier para a tela "Preço de venda", no lugar de baixar e importar o relatório.
 * Só leitura. O trabalho roda em segundo plano (as vendas de 90 dias levam mais de um minuto) e o resultado fica
 * em memória do processo — a tela consulta o andamento e depois busca a lista.
 */
export class PrecoVendaTrierService {
  private static estados = new Map<string, EstadoListaPreco>();
  private static listas = new Map<string, ListaPrecoVenda>();

  static estado(organizacaoId: string): EstadoListaPreco & { geradaEm: string | null; diasVendas: number | null; total: number | null } {
    const lista = this.listas.get(organizacaoId);
    return { ...(this.estados.get(organizacaoId) ?? OCIOSO), geradaEm: lista?.geradaEm ?? null, diasVendas: lista?.diasVendas ?? null, total: lista?.produtos.length ?? null };
  }

  static lista(organizacaoId: string): ListaPrecoVenda {
    const lista = this.listas.get(organizacaoId);
    if (!lista) throw new AppError('Ainda não há uma lista do Trier. Clique em buscar primeiro.', 404);
    return lista;
  }

  static async iniciar(organizacaoId: string, diasVendas = DIAS_VENDAS_PADRAO): Promise<EstadoListaPreco> {
    if (this.estados.get(organizacaoId)?.situacao === 'RODANDO') throw AppError.conflict('Já existe uma busca em andamento.');
    const { cliente } = await EstoqueTrierService.clienteDe(organizacaoId);
    const estado = this.novoEstado();
    this.estados.set(organizacaoId, estado);
    void this.executar(organizacaoId, cliente, diasVendas, estado);
    return { ...estado };
  }

  /** Para testes: dispara e espera terminar. */
  static async buscarAguardando(organizacaoId: string, diasVendas = DIAS_VENDAS_PADRAO): Promise<EstadoListaPreco> {
    if (this.estados.get(organizacaoId)?.situacao === 'RODANDO') throw AppError.conflict('Já existe uma busca em andamento.');
    const { cliente } = await EstoqueTrierService.clienteDe(organizacaoId);
    const estado = this.novoEstado();
    this.estados.set(organizacaoId, estado);
    await this.executar(organizacaoId, cliente, diasVendas, estado);
    return { ...estado };
  }

  private static novoEstado(): EstadoListaPreco {
    return { situacao: 'RODANDO', etapa: 'Começando', progresso: 0, iniciadaEm: new Date().toISOString(), terminouEm: null, erro: null };
  }

  private static async executar(organizacaoId: string, cliente: ClienteTrier, diasVendas: number, estado: EstadoListaPreco) {
    const etapa = (texto: string, progresso: number) => {
      estado.etapa = texto;
      estado.progresso = Math.max(estado.progresso, Math.min(99, Math.round(progresso)));
    };
    try {
      this.listas.set(organizacaoId, await this.montar(cliente, diasVendas, etapa));
      estado.situacao = 'CONCLUIDA';
      estado.etapa = 'Concluída';
      estado.progresso = 100;
    } catch (erro) {
      const conhecido = erro instanceof AppError || erro instanceof ErroTrier;
      if (!conhecido) logger.error('Falha inesperada ao buscar a lista de preços no Trier', { erro, organizacaoId });
      else logger.warn('Busca da lista de preços no Trier não concluída', { organizacaoId, motivo: erro.message });
      estado.situacao = 'ERRO';
      estado.erro = conhecido ? erro.message : 'Erro inesperado ao buscar no Trier.';
    } finally {
      estado.terminouEm = new Date().toISOString();
    }
  }

  private static async montar(cliente: ClienteTrier, diasVendas: number, etapa: (t: string, p: number) => void): Promise<ListaPrecoVenda> {
    const estoques = await EstoqueTrierService.lerEstoque(cliente, etapa);

    let quantidades: Map<number, number> | null = null;
    if (diasVendas > 0) {
      const lidas = await EstoqueTrierService.lerVendas(cliente, diasVendas, etapa, 6, 60);
      // sem nenhuma venda a lista sairia com "vendas 0" em tudo e o impacto no lucro ficaria errado: melhor parar
      if (lidas.vendasLidas === 0) {
        throw new AppError(`O Trier não devolveu nenhuma venda dos últimos ${diasVendas} dias. Confira o servidor e o token, ou busque sem as vendas.`, 422);
      }
      quantidades = lidas.quantidades;
    }

    const codigos = new Set<number>(estoques.keys());
    if (quantidades) for (const [codigo, qtd] of quantidades) if (qtd > 0) codigos.add(codigo);
    const cadastro = await EstoqueTrierService.lerCadastro(cliente, [...codigos], etapa, 68, 28);

    etapa('Montando a lista', 97);
    const produtos: ProdutoPrecoVenda[] = [];
    let comEstoque = 0;
    for (const [codigo, p] of cadastro) {
      const saldo = numero(estoques.get(codigo)?.quantidadeEstoque) ?? 0;
      if (saldo > 0) comEstoque++;
      produtos.push({
        codigo: String(codigo),
        ean: p.codigoBarras ? String(p.codigoBarras) : '',
        descricao: (p.nome ?? `Produto ${codigo}`).trim(),
        grupo: p.nomeGrupo?.trim() || (p.codigoGrupo != null ? String(p.codigoGrupo) : ''),
        fabricante: p.nomeLaboratorio?.trim() ?? '',
        custo: numero(p.valorCusto) ?? numero(p.valorCustoMedio),
        preco: numero(p.valorVenda),
        estoque: saldo,
        vendas: quantidades ? (quantidades.get(codigo) ?? 0) : null,
      });
    }
    if (produtos.length === 0) throw new AppError('O Trier não devolveu nenhum produto com estoque ou venda. Nada foi carregado.', 422);
    produtos.sort((a, b) => a.descricao.localeCompare(b.descricao, 'pt-BR'));
    return { geradaEm: new Date().toISOString(), diasVendas, comEstoque, soVendidos: produtos.length - comEstoque, produtos };
  }
}
