import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { Organizacao } from './Organizacao';

/** Resumo do que a última sincronização fez (guardado para a tela mostrar sem refazer nada). */
export interface ResultadoSincronizacaoTrier {
  ok: boolean;
  mensagem: string;
  /** Quando terminou (ISO). */
  em: string;
  importacaoId?: string | null;
  comEstoque?: number;
  parados?: number;
  /** Sem venda no período, mas fora da lista por terem chegado há poucos dias. */
  ignoradosRecentes?: number;
  vendasLidas?: number;
  novos?: number;
  atualizados?: number;
  saiuDoRelatorio?: number;
  diasSemVenda?: number;
  duracaoSegundos?: number;
}

/**
 * Como a organização chega à API do Trier (servidor da farmácia) — uma linha por organização.
 * O token é guardado CIFRADO (utils/cifra.ts) e nunca volta para o navegador.
 */
@Entity('trier_conexoes')
@Index(['organizacaoId'], { unique: true })
export class TrierConexao {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  /** Ex.: http://200.1.2.3:4647/sgfpod1 (sem /rest). */
  @Column({ name: 'url_base', type: 'varchar', length: 300 })
  urlBase!: string;

  @Column({ name: 'token_cifrado', type: 'text' })
  tokenCifrado!: string;

  /** Produto com estoque e SEM venda nesse número de dias é "parado". */
  @Column({ name: 'dias_sem_venda', type: 'int', default: 90 })
  diasSemVenda!: number;

  /** Quem chegou (última entrada) há menos de N dias fica fora: ainda não teve tempo de vender. */
  @Column({ name: 'dias_entrada_recente', type: 'int', default: 0 })
  diasEntradaRecente!: number;

  @Column({ name: 'ultima_sincronizacao_em', type: 'timestamptz', nullable: true })
  ultimaSincronizacaoEm!: Date | null;

  @Column({ name: 'ultimo_resultado', type: 'jsonb', nullable: true })
  ultimoResultado!: ResultadoSincronizacaoTrier | null;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;

  @UpdateDateColumn({ name: 'atualizado_em' })
  atualizadoEm!: Date;
}
