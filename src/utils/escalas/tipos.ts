/**
 * Tipos do motor de escalas. Tudo aqui é independente de banco e de Express:
 * o gerador, o validador e o mapa de cobertura recebem dados simples e devolvem
 * dados simples, para serem testados sem subir nada.
 *
 * Horários são "HH:MM" e datas "AAAA-MM-DD" (texto), nunca Date: escala é
 * calendário de parede da loja, e Date arrastaria fuso horário para dentro das regras.
 */

export const SETORES = ['BALCAO', 'WHATSAPP', 'ENTREGAS'] as const;
export type Setor = (typeof SETORES)[number];

export const ROTULO_SETOR: Record<Setor, string> = {
  BALCAO: 'Atendimento presencial',
  WHATSAPP: 'WhatsApp',
  ENTREGAS: 'Entregas',
};

export const ROTULO_SETOR_CURTO: Record<Setor, string> = {
  BALCAO: 'Balcão',
  WHATSAPP: 'WhatsApp',
  ENTREGAS: 'Entregas',
};

export const MODELOS_ESCALA = ['CINCO_DOIS', 'SEIS_UM', 'DOZE_TRINTA_SEIS', 'PERSONALIZADO', 'ESTAGIO'] as const;
export type ModeloEscala = (typeof MODELOS_ESCALA)[number];

export const TIPOS_DIA = ['TRABALHO', 'FOLGA', 'AUSENCIA'] as const;
export type TipoDia = (typeof TIPOS_DIA)[number];

export const ORIGENS_TURNO = ['AUTO', 'MANUAL', 'TROCA'] as const;
export type OrigemTurno = (typeof ORIGENS_TURNO)[number];

export interface Faixa {
  inicio: string;
  fim: string;
}

/** Mínimo de pessoas por setor e por hora cheia (0–23). Hora ausente = 0. */
export type MinimosPorSetor = Record<Setor, Record<string, number>>;

export interface Reforco {
  setor: Setor;
  /** Hora cheia de início e de fim (fim exclusivo). */
  deHora: number;
  ateHora: number;
  /** Quantas pessoas a mais que o mínimo se deseja nesse horário. */
  extra: number;
  /** Dias da semana (0 = domingo … 6 = sábado). Vazio = todos. */
  dias: number[];
}

export interface RegrasTrabalhistas {
  /** Descanso mínimo entre o fim de um turno e o começo do seguinte. */
  descansoMinimoHoras: number;
  jornadaMaximaDiariaMin: number;
  jornadaMaximaSemanalMin: number;
  /** Acima disso o intervalo mínimo é `intervaloLongoMin`. */
  jornadaParaIntervaloLongoMin: number;
  intervaloLongoMin: number;
  /** Entre 4h e `jornadaParaIntervaloLongoMin` de trabalho. */
  intervaloCurtoMin: number;
  /** Mais dias seguidos que isto = sem repouso semanal. */
  maxDiasConsecutivos: number;
  /** Diferença tolerada entre horas escaladas e carga contratual antes de avisar. */
  toleranciaCargaMin: number;
}

export interface DiaFechado {
  data: string;
  motivo: string | null;
}

export interface ConfigEscala {
  funcionamento: { semana: Faixa[]; domingo: Faixa[] };
  minimos: { semana: MinimosPorSetor; domingo: MinimosPorSetor };
  reforcos: Reforco[];
  regras: RegrasTrabalhistas;
  /** Presença acima de mínimo + isto é sinalizada como excesso. */
  excessoAcima: number;
  /** Modelo de escala padrão da loja: vale para colaboradores novos e aparece como sugestão ao gerar. */
  modeloPadrao?: ModeloEscala;
  /** Carga semanal da escala 5x2, em minutos (hoje 42h; a meta é chegar a 40h). */
  cargaCincoDoisMin?: number;
  /** Em todo o horário de funcionamento, ao menos 1 pessoa em Balcão, Entregas e WhatsApp, mesmo que os mínimos configurados sejam 0 (padrão: sim). */
  garantirCobertura?: boolean;
  /** Pedidos de troca com um colega só chegam ao gerente depois que o colega aceita (padrão: sim). */
  trocas?: { exigirAceiteColega: boolean };
  /** Dias em que a loja não abre (feriado, obra, evento…): ninguém é escalado e nenhum setor exige gente. */
  diasFechados?: DiaFechado[];
  /** Quantos dias para trás o rodízio de domingos e feriados olha (padrão 90). */
  rodizioJanelaDias?: number;
}

/** Situação do colaborador: só ATIVO entra nas escalas; as demais tiram a pessoa do gerador. */
export const STATUS_COLABORADOR = ['ATIVO', 'FERIAS', 'AFASTADO', 'ATESTADO'] as const;
export type StatusColaborador = (typeof STATUS_COLABORADOR)[number];

/** Tipo de vínculo: informa as particularidades de cada um (estágio e aprendizagem têm regras próprias). */
export const VINCULOS = ['CLT', 'ESTAGIO', 'APRENDIZ', 'TEMPORARIO', 'OUTRO'] as const;
export type Vinculo = (typeof VINCULOS)[number];

/** Horário em que a pessoa NÃO pode trabalhar, em certos dias da semana (vazio = todos os dias). */
export interface Indisponibilidade {
  dias: number[];
  inicio: string;
  fim: string;
  motivo?: string | null;
}

export interface PerfilColaborador {
  usuarioId: string;
  nome: string;
  cargo: string;
  setorPrincipal: Setor;
  /** Outros setores em que pode atuar (ex.: balconista que também atende WhatsApp). */
  setoresExtras: Setor[];
  modelo: ModeloEscala;
  cargaSemanalMin: number;
  /** Só para PERSONALIZADO (e para sobrescrever): dias de trabalho por semana. */
  diasTrabalhoSemana: number | null;
  horarioHabitual: Faixa | null;
  /** true = o gerador mantém exatamente o horário habitual. */
  horarioFixo: boolean;
  intervaloMin: number | null;
  /** Dias de folga preferidos/fixos (0 = domingo … 6 = sábado). */
  diasFolga: number[];
  /** Pode cobrir Entregas quando alguém da função folga. */
  podeSubstituirEntrega: boolean;
  /** O gerente liga/desliga a cobertura de Entregas por esta pessoa. */
  substitutoAtivo: boolean;
  /**
   * O substituto imediato de Entregas: quem assume quando um entregador folga. Por isso nunca folga
   * no mesmo dia que os entregadores (o gerador evita e a conferência avisa).
   */
  substitutoImediato?: boolean;
  /** No domingo e no feriado pode fazer qualquer horário dentro do funcionamento (não segue o horário fixo desses dias). */
  horarioLivreDomingo?: boolean;
  /** Data de admissão (AAAA-MM-DD): antes dela a pessoa não entra na escala. */
  dataAdmissao?: string | null;
  vinculo?: Vinculo;
  /** false = nunca escalar aos domingos (padrão: pode). */
  trabalhaDomingo?: boolean;
  /** false = nunca escalar em feriados (padrão: pode). */
  trabalhaFeriado?: boolean;
  /** Horários em que não tem disponibilidade (estudo, outro emprego, tratamento…). */
  indisponibilidades?: Indisponibilidade[];
  /** Hora em que o intervalo começa todo dia (HH:MM), quando a pessoa tem horário de almoço fixo. */
  intervaloInicioFixo?: string | null;
  ativo: boolean;
}

export interface ModeloTurno {
  id: string;
  nome: string;
  inicio: string;
  fim: string;
  intervaloMin: number;
  /** Dias da semana em que vale; vazio = todos. */
  dias: number[];
  ativo: boolean;
}

export interface Turno {
  usuarioId: string;
  data: string;
  tipo: TipoDia;
  inicio: string | null;
  fim: string | null;
  intervaloInicio: string | null;
  intervaloFim: string | null;
  setor: Setor | null;
  /** 'SUBSTITUTO' quando cobre outra função, 'REFORCO' quando é reforço. */
  funcao: string | null;
  cobrindoUsuarioId: string | null;
  reforco: boolean;
  modeloNome: string | null;
  origem: OrigemTurno;
  observacao: string | null;
}

export type Gravidade = 'ERRO' | 'AVISO' | 'INFO';

export type TipoConflito =
  | 'MODELO_TRABALHISTA'
  | 'SOBREPOSICAO'
  | 'HORARIO_INVALIDO'
  | 'DESCANSO_INSUFICIENTE'
  | 'EXCESSO_HORAS_DIA'
  | 'EXCESSO_HORAS_SEMANA'
  | 'ABAIXO_CARGA'
  | 'INTERVALO_INSUFICIENTE'
  | 'ALMOCO_SIMULTANEO'
  | 'DIAS_CONSECUTIVOS'
  | 'ESCALADO_NA_FOLGA'
  | 'FORA_DO_FUNCIONAMENTO'
  | 'COBERTURA_INSUFICIENTE'
  | 'SEM_COBERTURA'
  | 'EXCESSO_COBERTURA'
  | 'SETOR_NAO_HABILITADO'
  | 'COLABORADOR_INATIVO'
  | 'SUBSTITUTO_SEM_COBERTURA'
  | 'INDISPONIBILIDADE'
  | 'ANTES_DA_ADMISSAO'
  | 'VINCULO_INCONSISTENTE'
  | 'INTERVALO_FORA_DO_CADASTRO'
  | 'EDICAO_MANUAL';

export interface Conflito {
  tipo: TipoConflito;
  gravidade: Gravidade;
  mensagem: string;
  data?: string;
  usuarioId?: string;
  setor?: Setor;
  /** Hora cheia (início) quando o conflito é de cobertura. */
  deHora?: number;
  ateHora?: number;
  /** Números por trás da mensagem, para a tela resumir sem ler o texto: horas da semana/dia, o que era esperado e quantos faltam. */
  minutos?: number;
  referenciaMin?: number;
  falta?: number;
  /** Pessoas que o setor exige no horário (cobertura insuficiente). */
  exigido?: number;
}

export type StatusCobertura = 'FECHADO' | 'FALTA' | 'MINIMO' | 'ADEQUADA' | 'REFORCO' | 'EXCESSO';

export interface CoberturaHora {
  hora: number;
  presentes: number;
  minimo: number;
  /** Mínimo + reforço desejado nessa hora. */
  desejado: number;
  status: StatusCobertura;
}

export interface CoberturaDia {
  data: string;
  porSetor: Record<Setor, CoberturaHora[]>;
}
