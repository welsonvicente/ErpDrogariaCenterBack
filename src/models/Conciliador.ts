import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, Unique } from 'typeorm';
import { Organizacao } from './Organizacao';

/**
 * Conciliador Trier (Gestão): o que o gestor importou e decidiu fica no banco para ser retomado de qualquer
 * aparelho. Duas tabelas por organização:
 *  - ConciliadorSessao:  o estado de trabalho (relatórios já lidos, tolerâncias, conciliações manuais, equipe e
 *                        marcações) — uma por organização, como um "rascunho compartilhado".
 *  - ConciliadorArquivo: o arquivo ORIGINAL de cada relatório (PDF/XLS/XLSX), um por fonte, para baixar de volta.
 */

/** As quatro fontes do conciliador. */
export const CHAVES_CONCILIADOR = ['trier', 'pagpix', 'cielo', 'fechamento'] as const;
export type ChaveConciliador = (typeof CHAVES_CONCILIADOR)[number];

@Entity('conciliador_sessoes')
export class ConciliadorSessao {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Index({ unique: true })
  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  /** O estado que a tela do conciliador salva (relatórios lidos, tolerâncias, decisões manuais…). Opaco para o servidor. */
  @Column({ type: 'jsonb' })
  dados!: Record<string, unknown>;

  @Column({ name: 'tamanho_bytes', type: 'int' })
  tamanhoBytes!: number;

  @Column({ name: 'atualizado_por_nome', type: 'varchar', length: 160, nullable: true })
  atualizadoPorNome!: string | null;

  /** Marca da última gravação. A tela a devolve ao salvar: se outro aparelho gravou depois, o servidor avisa (409). */
  @Column({ name: 'atualizado_em', type: 'timestamptz' })
  atualizadoEm!: Date;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;
}

@Entity('conciliador_arquivos')
@Unique('uk_conciliador_arquivo_fonte', ['organizacaoId', 'chave'])
export class ConciliadorArquivo {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ type: 'varchar', length: 20 })
  chave!: ChaveConciliador;

  @Column({ length: 255 })
  nome!: string;

  @Column({ name: 'tipo_conteudo', length: 120, default: 'application/octet-stream' })
  tipoConteudo!: string;

  @Column({ type: 'int' })
  tamanho!: number;

  @Column({ type: 'bytea' })
  conteudo!: Buffer;

  @Column({ name: 'enviado_por_nome', type: 'varchar', length: 160, nullable: true })
  enviadoPorNome!: string | null;

  @Column({ name: 'enviado_em', type: 'timestamptz' })
  enviadoEm!: Date;
}
