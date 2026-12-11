import { PerfilUsuario } from '../models/Usuario';

/**
 * Ferramentas do painel que o ADMIN pode liberar pessoa a pessoa.
 *
 * `chave` é o que fica gravado no banco e viaja no token/sessão: nunca renomear
 * sem migrar os dados. A lista de telas de cada ferramenta mora no front
 * (frontend/src/utils/permissoes.ts) — as chaves precisam ser as mesmas.
 */
export const MODULOS = [
  { chave: 'GASTOS', rotulo: 'Gastos', descricao: 'Dashboard de despesas, categorias e exportação.' },
  { chave: 'PRECO_VENDA', rotulo: 'Preço de venda', descricao: 'Avaliação de preços e busca de produtos no Trier.' },
  { chave: 'CALENDARIO_COMPRAS', rotulo: 'Calendário de compras', descricao: 'Planejamento de compras.' },
  { chave: 'CRITICA_PEDIDO', rotulo: 'Crítica de pedido', descricao: 'Compara cota de preço com o Trier.' },
  { chave: 'CONCILIADOR', rotulo: 'Conciliador Trier', descricao: 'Conciliação financeira (Trier × PaggPix/Stone/Cielo).' },
  { chave: 'ESTOQUE', rotulo: 'Estoque parado', descricao: 'Produtos parados, ranking, plano de ação e sincronização com o Trier.' },
  { chave: 'FISCAL', rotulo: 'Monitor Fiscal', descricao: 'Notas de entrada (SEFAZ), envio de XML e manifestação.' },
  { chave: 'FUNCIONARIOS', rotulo: 'Funcionários', descricao: 'Cadastro de funcionários e redefinição de PIN.' },
  { chave: 'PONTO', rotulo: 'Ponto', descricao: 'Controle de ponto da equipe.' },
  { chave: 'ESCALAS', rotulo: 'Escalas', descricao: 'Geração e edição de escalas de trabalho.' },
  { chave: 'AUDITORIA', rotulo: 'Auditoria', descricao: 'Registro de quem fez o quê no sistema.' },
] as const;

export type ModuloChave = (typeof MODULOS)[number]['chave'];
export const CHAVES_MODULOS: ModuloChave[] = MODULOS.map((m) => m.chave);

export const ehModuloValido = (chave: string): chave is ModuloChave => (CHAVES_MODULOS as string[]).includes(chave);

interface PessoaComPermissoes {
  perfil: PerfilUsuario;
  /** `null` = nunca restringido: ADMIN/GERENTE veem tudo (como sempre foi), FUNCIONARIO não vê nada do painel. */
  permissoes: string[] | null;
}

/**
 * O que a pessoa pode abrir de verdade.
 *  - ADMIN: tudo, sempre (é o dono da conta; ninguém, nem ele, se tranca fora).
 *  - GERENTE sem lista: tudo. É o comportamento de antes das permissões, então
 *    ninguém perde acesso no deploy — o ADMIN restringe quando quiser.
 *  - GERENTE com lista, ou FUNCIONARIO com lista: só o que está na lista.
 *  - FUNCIONARIO sem lista: nada do painel (só lança o gasto dele, como sempre).
 * Chaves que não existem mais no catálogo são ignoradas.
 */
export function modulosDe(pessoa: PessoaComPermissoes): ModuloChave[] {
  if (pessoa.perfil === PerfilUsuario.ADMIN) return [...CHAVES_MODULOS];
  if (pessoa.permissoes === null) return pessoa.perfil === PerfilUsuario.GERENTE ? [...CHAVES_MODULOS] : [];
  return CHAVES_MODULOS.filter((chave) => pessoa.permissoes!.includes(chave));
}

export const podeUsarModulo = (pessoa: PessoaComPermissoes, modulo: ModuloChave): boolean => modulosDe(pessoa).includes(modulo);

/** Tem alguma porta aberta para o painel? Quem tem precisa de PIN forte se entra por PIN. */
export const temAcessoAoPainel = (pessoa: PessoaComPermissoes): boolean => modulosDe(pessoa).length > 0;
