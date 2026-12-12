import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryColumn, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';
import type { ConfigEscala, Conflito, Faixa, Indisponibilidade, ModeloEscala, OrigemTurno, Setor, StatusColaborador, TipoDia, Vinculo } from '../utils/escalas/tipos';
import { Organizacao } from './Organizacao';
import { Usuario } from './Usuario';

/**
 * Gerador de escalas. Tudo por organização, e tudo separado do módulo Folgas (que continua guardando
 * os dados dele na área de armazenamento própria): aqui as folgas da escala são linhas de `escala_turnos`
 * com tipo FOLGA, para que uma integração futura seja um adaptador, não uma migração.
 *
 *  - EscalaConfig:        regras da loja (funcionamento, mínimos por hora, reforços, regras trabalhistas) — uma linha por organização.
 *  - EscalaColaborador:   o perfil de escala de um Usuario (reaproveita o cadastro existente; não duplica pessoas).
 *  - EscalaModeloTurno:   "Manhã 07–15", "Tarde 13–21"… modelos de turno reutilizáveis.
 *  - Escala:              um período (semana/quinzena/mês) com status e versão. `simulacao` = rascunho de teste, fora do oficial.
 *  - EscalaTurno:         o dia de uma pessoa na escala (trabalho, folga ou ausência) — uma linha por pessoa por dia.
 *  - EscalaHistorico:     toda alteração: quem, quando, antes e depois.
 *  - EscalaVersao:        foto da escala a cada publicação.
 *  - EscalaTroca:         pedidos de troca/folga/ausência e a decisão do gerente.
 *  - EscalaNotificacao:   avisos para a pessoa (escala publicada, troca aprovada…).
 */

export type StatusEscala = 'RASCUNHO' | 'APROVADA' | 'PUBLICADA' | 'ARQUIVADA';
export type TipoPeriodo = 'SEMANAL' | 'QUINZENAL' | 'MENSAL' | 'PERSONALIZADO';
export type TipoTroca = 'HORARIO' | 'TURNO' | 'DIA' | 'FOLGA' | 'SUBSTITUICAO' | 'AUSENCIA';
export type StatusTroca = 'AGUARDANDO_COLEGA' | 'AGUARDANDO_APROVACAO' | 'APROVADA' | 'RECUSADA' | 'CANCELADA';

@Entity('escala_config')
export class EscalaConfig {
  @PrimaryColumn({ name: 'organizacao_id', type: 'uuid' })
  organizacaoId!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ type: 'jsonb' })
  config!: ConfigEscala;

  @UpdateDateColumn({ name: 'atualizado_em' })
  atualizadoEm!: Date;
}

@Entity('escala_colaboradores')
@Unique('uk_escala_colaborador_usuario', ['organizacaoId', 'usuarioId'])
export class EscalaColaborador {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @ManyToOne(() => Usuario, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'usuario_id' })
  usuario!: Usuario;

  @Column({ name: 'usuario_id' })
  usuarioId!: string;

  @Column({ length: 60, default: 'Balconista' })
  cargo!: string;

  @Column({ name: 'setor_principal', type: 'varchar', length: 20, default: 'BALCAO' })
  setorPrincipal!: Setor;

  @Column({ name: 'setores_extras', type: 'jsonb', default: () => "'[]'" })
  setoresExtras!: Setor[];

  @Column({ type: 'varchar', length: 20, default: 'SEIS_UM' })
  modelo!: ModeloEscala;

  @Column({ name: 'carga_semanal_min', type: 'int', default: 2640 })
  cargaSemanalMin!: number;

  @Column({ name: 'dias_trabalho_semana', type: 'int', nullable: true })
  diasTrabalhoSemana!: number | null;

  @Column({ name: 'horario_habitual', type: 'jsonb', nullable: true })
  horarioHabitual!: Faixa | null;

  @Column({ name: 'horario_fixo', default: false })
  horarioFixo!: boolean;

  @Column({ name: 'intervalo_min', type: 'int', nullable: true })
  intervaloMin!: number | null;

  @Column({ name: 'dias_folga', type: 'jsonb', default: () => "'[]'" })
  diasFolga!: number[];

  @Column({ name: 'pode_substituir_entrega', default: false })
  podeSubstituirEntrega!: boolean;

  @Column({ name: 'substituto_ativo', default: false })
  substitutoAtivo!: boolean;

  /** Quem assume as entregas quando um entregador folga; não folga no mesmo dia que eles. */
  @Column({ name: 'substituto_imediato', default: false })
  substitutoImediato!: boolean;

  /** No domingo e no feriado a pessoa pode fazer qualquer horário (não segue o horário fixo desses dias). */
  @Column({ name: 'horario_livre_domingo', default: false })
  horarioLivreDomingo!: boolean;

  /** Antes desta data a pessoa não entra na escala (AAAA-MM-DD). */
  @Column({ name: 'data_admissao', type: 'date', nullable: true })
  dataAdmissao!: string | null;

  /** null = não informado (nenhuma conferência de vínculo é feita). */
  @Column({ type: 'varchar', length: 20, nullable: true })
  vinculo!: Vinculo | null;

  @Column({ name: 'trabalha_domingo', default: true })
  trabalhaDomingo!: boolean;

  @Column({ name: 'trabalha_feriado', default: true })
  trabalhaFeriado!: boolean;

  /** Horários em que a pessoa não pode trabalhar (ver utils/escalas/restricoes.ts). */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  indisponibilidades!: Indisponibilidade[];

  @Column({ name: 'intervalo_inicio_fixo', type: 'varchar', length: 5, nullable: true })
  intervaloInicioFixo!: string | null;

  @Column({ default: true })
  ativo!: boolean;

  @Column({ type: 'text', nullable: true })
  observacoes!: string | null;

  /** Situação da pessoa. Diferente de ATIVO = fora das escalas (férias, afastamento, atestado). */
  @Column({ type: 'varchar', length: 20, default: 'ATIVO' })
  status!: StatusColaborador;

  /** Recado do gerente para a própria pessoa (aparece em "Minha escala"). */
  @Column({ type: 'text', nullable: true })
  recado!: string | null;

  @Column({ name: 'recado_em', type: 'timestamptz', nullable: true })
  recadoEm!: Date | null;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;

  @UpdateDateColumn({ name: 'atualizado_em' })
  atualizadoEm!: Date;
}

@Entity('escala_modelos_turno')
export class EscalaModeloTurno {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Index()
  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ length: 60 })
  nome!: string;

  @Column({ length: 5 })
  inicio!: string;

  @Column({ length: 5 })
  fim!: string;

  @Column({ name: 'intervalo_min', type: 'int', default: 60 })
  intervaloMin!: number;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  dias!: number[];

  @Column({ default: true })
  ativo!: boolean;
}

@Entity('escalas')
export class Escala {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Index()
  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ length: 120 })
  nome!: string;

  @Column({ type: 'varchar', length: 20, default: 'SEMANAL' })
  tipo!: TipoPeriodo;

  @Column({ name: 'data_inicio', type: 'date' })
  dataInicio!: string;

  @Column({ name: 'data_fim', type: 'date' })
  dataFim!: string;

  @Column({ type: 'varchar', length: 20, default: 'RASCUNHO' })
  status!: StatusEscala;

  @Column({ type: 'int', default: 1 })
  versao!: number;

  /** Modelo escolhido ao gerar (vale para todos). Nulo = cada um usa o modelo do próprio cadastro. */
  @Column({ name: 'modelo_forcado', type: 'varchar', length: 20, nullable: true })
  modeloForcado!: ModeloEscala | null;

  /** Simulação: nunca vira oficial, não notifica ninguém e não aparece para os colaboradores. */
  @Column({ default: false })
  simulacao!: boolean;

  @Column({ name: 'criado_por_nome', type: 'varchar', length: 160, nullable: true })
  criadoPorNome!: string | null;

  @Column({ name: 'aprovada_em', type: 'timestamptz', nullable: true })
  aprovadaEm!: Date | null;

  @Column({ name: 'aprovada_por_nome', type: 'varchar', length: 160, nullable: true })
  aprovadaPorNome!: string | null;

  @Column({ name: 'publicada_em', type: 'timestamptz', nullable: true })
  publicadaEm!: Date | null;

  @Column({ name: 'publicada_por_nome', type: 'varchar', length: 160, nullable: true })
  publicadaPorNome!: string | null;

  /** Se foi publicada com conflitos, o gerente confirmou conscientemente — fica registrado. */
  @Column({ name: 'publicada_com_conflitos', default: false })
  publicadaComConflitos!: boolean;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;

  @UpdateDateColumn({ name: 'atualizado_em' })
  atualizadoEm!: Date;
}

@Entity('escala_turnos')
@Unique('uk_escala_turno_pessoa_dia', ['escalaId', 'usuarioId', 'data'])
@Index('IDX_escala_turnos_escala_data', ['escalaId', 'data'])
export class EscalaTurno {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @ManyToOne(() => Escala, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'escala_id' })
  escala!: Escala;

  @Column({ name: 'escala_id' })
  escalaId!: string;

  @ManyToOne(() => Usuario, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'usuario_id' })
  usuario!: Usuario;

  @Column({ name: 'usuario_id' })
  usuarioId!: string;

  @Column({ type: 'date' })
  data!: string;

  @Column({ type: 'varchar', length: 10, default: 'TRABALHO' })
  tipo!: TipoDia;

  @Column({ type: 'varchar', length: 5, nullable: true })
  inicio!: string | null;

  @Column({ type: 'varchar', length: 5, nullable: true })
  fim!: string | null;

  @Column({ name: 'intervalo_inicio', type: 'varchar', length: 5, nullable: true })
  intervaloInicio!: string | null;

  @Column({ name: 'intervalo_fim', type: 'varchar', length: 5, nullable: true })
  intervaloFim!: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  setor!: Setor | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  funcao!: string | null;

  @Column({ name: 'cobrindo_usuario_id', type: 'uuid', nullable: true })
  cobrindoUsuarioId!: string | null;

  @Column({ default: false })
  reforco!: boolean;

  @Column({ name: 'modelo_nome', type: 'varchar', length: 60, nullable: true })
  modeloNome!: string | null;

  @Column({ type: 'varchar', length: 10, default: 'AUTO' })
  origem!: OrigemTurno;

  @Column({ type: 'varchar', length: 300, nullable: true })
  observacao!: string | null;
}

@Entity('escala_historico')
export class EscalaHistorico {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Index()
  @Column({ name: 'escala_id' })
  escalaId!: string;

  @Column({ type: 'int' })
  versao!: number;

  /** ex.: "escala.gerada", "turno.editado", "escala.publicada", "troca.aprovada". */
  @Column({ length: 40 })
  acao!: string;

  @Column({ name: 'usuario_alvo_id', type: 'uuid', nullable: true })
  usuarioAlvoId!: string | null;

  @Column({ type: 'date', nullable: true })
  data!: string | null;

  @Column({ type: 'jsonb', nullable: true })
  antes!: unknown;

  @Column({ type: 'jsonb', nullable: true })
  depois!: unknown;

  @Column({ type: 'text', nullable: true })
  motivo!: string | null;

  @Column({ name: 'autor_nome', length: 160 })
  autorNome!: string;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;
}

@Entity('escala_versoes')
@Unique('uk_escala_versao', ['escalaId', 'versao'])
export class EscalaVersao {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ name: 'escala_id' })
  escalaId!: string;

  @Column({ type: 'int' })
  versao!: number;

  @Column({ type: 'text', nullable: true })
  motivo!: string | null;

  @Column({ name: 'autor_nome', length: 160 })
  autorNome!: string;

  @Column({ type: 'jsonb' })
  turnos!: unknown;

  @Column({ type: 'jsonb', nullable: true })
  conflitos!: Conflito[] | null;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;
}

@Entity('escala_trocas')
export class EscalaTroca {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ name: 'escala_id', type: 'uuid', nullable: true })
  escalaId!: string | null;

  @Column({ type: 'varchar', length: 20 })
  tipo!: TipoTroca;

  @Column({ type: 'varchar', length: 24, default: 'AGUARDANDO_APROVACAO' })
  status!: StatusTroca;

  @Column({ name: 'solicitante_id' })
  solicitanteId!: string;

  /** Colega com quem se troca/que cobre; nulo em pedidos de folga ou ausência. */
  @Column({ name: 'destinatario_id', type: 'uuid', nullable: true })
  destinatarioId!: string | null;

  @Column({ name: 'data_origem', type: 'date' })
  dataOrigem!: string;

  @Column({ name: 'data_destino', type: 'date', nullable: true })
  dataDestino!: string | null;

  /** Horário desejado (tipo HORARIO). */
  @Column({ name: 'inicio_desejado', type: 'varchar', length: 5, nullable: true })
  inicioDesejado!: string | null;

  @Column({ name: 'fim_desejado', type: 'varchar', length: 5, nullable: true })
  fimDesejado!: string | null;

  @Column({ type: 'text', nullable: true })
  motivo!: string | null;

  @Column({ name: 'resposta_colega', type: 'varchar', length: 20, nullable: true })
  respostaColega!: 'ACEITOU' | 'RECUSOU' | null;

  @Column({ name: 'decidido_por_nome', type: 'varchar', length: 160, nullable: true })
  decididoPorNome!: string | null;

  @Column({ name: 'decidido_em', type: 'timestamptz', nullable: true })
  decididoEm!: Date | null;

  @Column({ name: 'decisao_motivo', type: 'text', nullable: true })
  decisaoMotivo!: string | null;

  /** Conflitos que a validação automática encontrou no momento do pedido. */
  @Column({ type: 'jsonb', nullable: true })
  conflitos!: Conflito[] | null;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;

  @UpdateDateColumn({ name: 'atualizado_em' })
  atualizadoEm!: Date;
}

@Entity('escala_notificacoes')
export class EscalaNotificacao {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Index()
  @Column({ name: 'usuario_id' })
  usuarioId!: string;

  @Column({ length: 40 })
  tipo!: string;

  @Column({ length: 160 })
  titulo!: string;

  @Column({ type: 'text', nullable: true })
  mensagem!: string | null;

  @Column({ default: false })
  lida!: boolean;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;
}

export type TipoAusencia = 'FERIAS' | 'ATESTADO' | 'AFASTAMENTO' | 'OUTRO';

/** Período em que a pessoa não pode ser escalada (férias, atestado…). O gerador trata cada dia como ausência fixa. */
@Entity('escala_ausencias')
export class EscalaAusencia {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Index()
  @Column({ name: 'usuario_id' })
  usuarioId!: string;

  @Column({ type: 'varchar', length: 20, default: 'FERIAS' })
  tipo!: TipoAusencia;

  @Column({ name: 'data_inicio', type: 'date' })
  dataInicio!: string;

  @Column({ name: 'data_fim', type: 'date' })
  dataFim!: string;

  @Column({ type: 'varchar', length: 300, nullable: true })
  observacao!: string | null;

  @Column({ name: 'criado_por_nome', type: 'varchar', length: 160, nullable: true })
  criadoPorNome!: string | null;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;
}
