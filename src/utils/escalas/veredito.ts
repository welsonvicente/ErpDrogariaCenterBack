import { Conflito, TipoConflito } from './tipos';

/**
 * O selo da escala: resume em uma palavra se ela pode ir para a equipe.
 *  - APROVADA: nenhuma regra configurada foi descumprida.
 *  - APROVADA_COM_ALERTAS: não há violação grave, mas há pontos que pedem conferência.
 *  - NAO_APROVADA: existe ao menos um conflito crítico (gravidade ERRO). Só publica com decisão expressa e justificativa.
 * Avisos de gravidade INFO (observações) não mudam o selo.
 */
export type StatusVeredito = 'APROVADA' | 'APROVADA_COM_ALERTAS' | 'NAO_APROVADA';

export interface MotivoVeredito {
  tipo: TipoConflito;
  gravidade: 'ERRO' | 'AVISO';
  quantidade: number;
  /** Em linguagem de gerente: o que isso significa. */
  titulo: string;
  /** Uma mensagem real da escala, para o gerente ver um caso concreto. */
  exemplo: string;
}

export interface Veredito {
  status: StatusVeredito;
  rotulo: string;
  /** Frase que explica o selo (por que foi aprovada, aprovada com alertas ou não aprovada). */
  explicacao: string;
  criticos: number;
  alertas: number;
  motivos: MotivoVeredito[];
}

const TITULO: Record<TipoConflito, string> = {
  MODELO_TRABALHISTA: 'O modelo de escala pede conferência',
  SOBREPOSICAO: 'Mais de um lançamento para a mesma pessoa no mesmo dia',
  HORARIO_INVALIDO: 'Horário ou intervalo inválido',
  DESCANSO_INSUFICIENTE: 'Descanso entre jornadas abaixo do mínimo',
  EXCESSO_HORAS_DIA: 'Jornada diária acima do limite',
  EXCESSO_HORAS_SEMANA: 'Horas da semana acima do limite ou da carga',
  ABAIXO_CARGA: 'Semana abaixo da carga contratual',
  INTERVALO_INSUFICIENTE: 'Intervalo menor que o exigido',
  ALMOCO_SIMULTANEO: 'Pessoas almoçando ao mesmo tempo',
  DIAS_CONSECUTIVOS: 'Muitos dias seguidos sem folga',
  ESCALADO_NA_FOLGA: 'Pessoa escalada num dia de folga fixa',
  FORA_DO_FUNCIONAMENTO: 'Turno fora do horário de funcionamento',
  COBERTURA_INSUFICIENTE: 'Cobertura abaixo do mínimo em algum horário',
  SEM_COBERTURA: 'Setor sem ninguém em algum horário',
  EXCESSO_COBERTURA: 'Gente sobrando em algum horário',
  SETOR_NAO_HABILITADO: 'Pessoa escalada num setor para o qual não está habilitada',
  COLABORADOR_INATIVO: 'Pessoa inativa escalada',
  SUBSTITUTO_SEM_COBERTURA: 'Entregas sem substituto no dia',
  INDISPONIBILIDADE: 'Pessoa escalada num dia ou horário em que não pode trabalhar',
  ANTES_DA_ADMISSAO: 'Pessoa escalada antes da data de admissão',
  VINCULO_INCONSISTENTE: 'Vínculo e modelo de escala não combinam',
  INTERVALO_FORA_DO_CADASTRO: 'Intervalo fora do horário combinado no cadastro',
  EDICAO_MANUAL: 'Edição manual a conferir',
};

export function calcularVeredito(conflitos: Conflito[]): Veredito {
  const relevantes = conflitos.filter((c) => c.gravidade === 'ERRO' || c.gravidade === 'AVISO');
  const criticos = relevantes.filter((c) => c.gravidade === 'ERRO').length;
  const alertas = relevantes.length - criticos;

  const grupos = new Map<string, MotivoVeredito>();
  for (const c of relevantes) {
    const gravidade = c.gravidade as 'ERRO' | 'AVISO';
    const chave = `${gravidade}|${c.tipo}`;
    const atual = grupos.get(chave);
    if (atual) atual.quantidade += 1;
    else grupos.set(chave, { tipo: c.tipo, gravidade, quantidade: 1, titulo: TITULO[c.tipo] ?? c.tipo, exemplo: c.mensagem });
  }
  // críticos primeiro, depois pelos mais frequentes
  const motivos = [...grupos.values()].sort((a, b) => (a.gravidade === b.gravidade ? b.quantidade - a.quantidade : a.gravidade === 'ERRO' ? -1 : 1));

  const lista = (g: 'ERRO' | 'AVISO') =>
    motivos
      .filter((m) => m.gravidade === g)
      .slice(0, 3)
      .map((m) => `${m.titulo.toLowerCase()} (${m.quantidade})`)
      .join('; ');

  if (criticos > 0) {
    return {
      status: 'NAO_APROVADA',
      rotulo: 'Não aprovada',
      explicacao: `${criticos} ${criticos === 1 ? 'conflito crítico impede' : 'conflitos críticos impedem'} a aprovação: ${lista('ERRO')}. Corrija ou publique com uma justificativa registrada.`,
      criticos,
      alertas,
      motivos,
    };
  }
  if (alertas > 0) {
    return {
      status: 'APROVADA_COM_ALERTAS',
      rotulo: 'Aprovada com alertas',
      explicacao: `Nenhuma regra obrigatória foi descumprida, mas ${alertas === 1 ? 'há 1 ponto' : `há ${alertas} pontos`} para conferir: ${lista('AVISO')}.`,
      criticos: 0,
      alertas,
      motivos,
    };
  }
  return { status: 'APROVADA', rotulo: 'Aprovada', explicacao: 'Todas as regras configuradas foram atendidas.', criticos: 0, alertas: 0, motivos: [] };
}
