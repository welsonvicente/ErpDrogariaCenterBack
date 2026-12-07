import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { Organizacao } from './Organizacao';

/**
 * Credenciais da API do PaggPix da organização (uma linha por organização), usadas pelo Conciliador para buscar
 * os recebimentos PIX direto, sem importar o relatório. Client ID e Client Secret ficam CIFRADOS (utils/cifra.ts)
 * e nunca voltam para o navegador.
 */
@Entity('paggpix_conexoes')
@Index(['organizacaoId'], { unique: true })
export class PaggpixConexao {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ name: 'client_id_cifrado', type: 'text' })
  clientIdCifrado!: string;

  @Column({ name: 'client_secret_cifrado', type: 'text' })
  clientSecretCifrado!: string;

  /** Final do Client ID em claro, só para a tela mostrar "terminado em ..." sem decifrar nada. */
  @Column({ name: 'client_id_final', type: 'varchar', length: 8 })
  clientIdFinal!: string;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;

  @UpdateDateColumn({ name: 'atualizado_em' })
  atualizadoEm!: Date;
}
