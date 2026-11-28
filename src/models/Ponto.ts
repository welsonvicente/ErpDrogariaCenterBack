import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, Unique, UpdateDateColumn } from 'typeorm';
import { numericTransformer } from '../utils/numericTransformer';
import { Organizacao } from './Organizacao';
import { Usuario } from './Usuario';

/**
 * Controle de ponto. Seis tabelas pequenas, todas por organização:
 *
 *  - PontoConfig:       regras da loja (local, exigências, limites) — uma linha por organização.
 *  - PontoColaborador:  quem bate ponto, por qual método (rosto ou digital) e o consentimento (LGPD).
 *  - PontoBiometria:    o que identifica a pessoa — SEMPRE cifrado; nunca volta pela API.
 *  - PontoTerminal:     aparelho da loja autorizado pelo gestor a registrar batidas.
 *  - PontoDesafio:      "pedido de batida" de uso único, com prazo (impede repetir uma resposta antiga).
 *  - PontoRegistro:     a batida em si. Inalterável: o banco recusa UPDATE e DELETE (ver a migration).
 */

export enum MetodoPonto {
  FACIAL = 'FACIAL',
  DIGITAL = 'DIGITAL',
}

export enum MetodoRegistro {
  FACIAL = 'FACIAL',
  DIGITAL = 'DIGITAL',
  /** Lançado pelo gestor, com justificativa. */
  MANUAL = 'MANUAL',
}

export enum TipoBatida {
  ENTRADA = 'ENTRADA',
  SAIDA_INTERVALO = 'SAIDA_INTERVALO',
  RETORNO_INTERVALO = 'RETORNO_INTERVALO',
  SAIDA = 'SAIDA',
  /** Não é uma batida: anula outra (a original continua lá, marcada como cancelada). */
  CANCELAMENTO = 'CANCELAMENTO',
}

export enum OrigemBatida {
  TERMINAL = 'TERMINAL',
  AJUSTE = 'AJUSTE',
}

@Entity('ponto_config')
export class PontoConfig {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Index({ unique: true })
  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ name: 'exigir_foto', default: true })
  exigirFoto!: boolean;

  /** Pede um movimento (piscar/virar o rosto) antes de aceitar o rosto. */
  @Column({ name: 'exigir_prova_de_vida', default: true })
  exigirProvaDeVida!: boolean;

  @Column({ name: 'exigir_local', default: false })
  exigirLocal!: boolean;

  @Column({ type: 'double precision', nullable: true })
  latitude!: number | null;

  @Column({ type: 'double precision', nullable: true })
  longitude!: number | null;

  @Column({ name: 'raio_metros', type: 'int', default: 150 })
  raioMetros!: number;

  /** Distância máxima entre dois rostos para serem a mesma pessoa (menor = mais exigente). */
  @Column({ name: 'limite_rosto', type: 'numeric', precision: 4, scale: 2, default: 0.5, transformer: numericTransformer })
  limiteRosto!: number;

  /** Segundos mínimos entre duas batidas da mesma pessoa (evita batida dupla sem querer). */
  @Column({ name: 'intervalo_minimo_segundos', type: 'int', default: 60 })
  intervaloMinimoSegundos!: number;

  @Column({ name: 'fuso_horario', length: 60, default: 'America/Recife' })
  fusoHorario!: string;

  @UpdateDateColumn({ name: 'atualizado_em' })
  atualizadoEm!: Date;
}

@Entity('ponto_colaboradores')
@Unique('uk_ponto_colaborador_usuario', ['organizacaoId', 'usuarioId'])
export class PontoColaborador {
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

  @Column({ type: 'enum', enum: MetodoPonto, enumName: 'ponto_metodo_enum' })
  metodo!: MetodoPonto;

  @Column({ default: true })
  ativo!: boolean;

  /** Quando a pessoa autorizou o uso da biometria (dado pessoal sensível — LGPD). Sem isto não se cadastra biometria. */
  @Column({ name: 'consentimento_em', type: 'timestamptz', nullable: true })
  consentimentoEm!: Date | null;

  @Column({ name: 'consentimento_por_nome', type: 'varchar', length: 160, nullable: true })
  consentimentoPorNome!: string | null;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;

  @UpdateDateColumn({ name: 'atualizado_em' })
  atualizadoEm!: Date;
}

@Entity('ponto_biometrias')
@Index(['organizacaoId', 'usuarioId'])
export class PontoBiometria {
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

  @Column({ type: 'enum', enum: MetodoPonto, enumName: 'ponto_metodo_enum' })
  tipo!: MetodoPonto;

  /**
   * JSON cifrado (AES-256-GCM, ver utils/cifra.ts). Facial: as amostras do rosto (128 números cada).
   * Digital: id, chave pública e contador da credencial WebAuthn. Nunca é devolvido pela API.
   */
  @Column({ type: 'text' })
  dados!: string;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;

  @UpdateDateColumn({ name: 'atualizado_em' })
  atualizadoEm!: Date;
}

@Entity('ponto_terminais')
export class PontoTerminal {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Index()
  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ length: 80 })
  nome!: string;

  /** SHA-256 do token. O token em si só aparece uma vez, quando o gestor autoriza o aparelho. */
  @Index({ unique: true })
  @Column({ name: 'token_hash', length: 64 })
  tokenHash!: string;

  @Column({ default: true })
  ativo!: boolean;

  @Column({ name: 'criado_por_nome', type: 'varchar', length: 160, nullable: true })
  criadoPorNome!: string | null;

  @Column({ name: 'ultimo_uso_em', type: 'timestamptz', nullable: true })
  ultimoUsoEm!: Date | null;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;
}

@Entity('ponto_desafios')
export class PontoDesafio {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Index()
  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ name: 'usuario_id' })
  usuarioId!: string;

  @Column({ name: 'terminal_id', type: 'uuid', nullable: true })
  terminalId!: string | null;

  /** 'BATIDA' ou 'CADASTRO_DIGITAL'. */
  @Column({ length: 30 })
  finalidade!: string;

  /** Desafio criptográfico (digital) ou apenas um identificador aleatório (rosto). */
  @Column({ type: 'text' })
  desafio!: string;

  /** Movimento pedido na prova de vida (PISCAR, VIRAR_ESQUERDA, VIRAR_DIREITA), quando há. */
  @Column({ type: 'varchar', length: 20, nullable: true })
  prova!: string | null;

  @Column({ name: 'expira_em', type: 'timestamptz' })
  expiraEm!: Date;

  @Column({ name: 'usado_em', type: 'timestamptz', nullable: true })
  usadoEm!: Date | null;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;
}

@Entity('ponto_registros')
@Unique('uk_ponto_registro_nsr', ['organizacaoId', 'nsr'])
@Index(['organizacaoId', 'usuarioId', 'registradoEm'])
export class PontoRegistro {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  /** Número Sequencial de Registro: 1, 2, 3… por organização, sem buracos — aparece no comprovante. */
  @Column({ type: 'int' })
  nsr!: number;

  @Column({ name: 'usuario_id' })
  usuarioId!: string;

  /** Nome copiado na hora (o registro continua legível se a conta for renomeada ou apagada). */
  @Column({ name: 'usuario_nome', length: 120 })
  usuarioNome!: string;

  @Column({ type: 'enum', enum: TipoBatida, enumName: 'ponto_registro_tipo_enum' })
  tipo!: TipoBatida;

  @Column({ name: 'registrado_em', type: 'timestamptz' })
  registradoEm!: Date;

  @Column({ type: 'enum', enum: OrigemBatida, enumName: 'ponto_registro_origem_enum' })
  origem!: OrigemBatida;

  @Column({ type: 'enum', enum: MetodoRegistro, enumName: 'ponto_registro_metodo_enum' })
  metodo!: MetodoRegistro;

  @Column({ name: 'terminal_id', type: 'uuid', nullable: true })
  terminalId!: string | null;

  /** Quão parecido o rosto foi com o cadastrado (distância; menor = mais parecido). */
  @Column({ type: 'numeric', precision: 5, scale: 3, nullable: true, transformer: numericTransformer })
  distancia!: number | null;

  @Column({ type: 'double precision', nullable: true })
  latitude!: number | null;

  @Column({ type: 'double precision', nullable: true })
  longitude!: number | null;

  @Column({ name: 'precisao_metros', type: 'int', nullable: true })
  precisaoMetros!: number | null;

  /** Foto pequena (JPEG) tirada na hora da batida, para conferência do gestor. */
  @Column({ type: 'bytea', nullable: true })
  foto!: Buffer | null;

  /** Obrigatória nos ajustes feitos pelo gestor. */
  @Column({ type: 'text', nullable: true })
  justificativa!: string | null;

  @Column({ name: 'criado_por_nome', type: 'varchar', length: 160, nullable: true })
  criadoPorNome!: string | null;

  /** Para o tipo CANCELAMENTO: qual registro foi anulado. */
  @Column({ name: 'cancela_registro_id', type: 'uuid', nullable: true })
  cancelaRegistroId!: string | null;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;
}
