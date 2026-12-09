import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { Organizacao } from './Organizacao';

/**
 * Acesso da organização à API EXTC (Extrato Eletrônico) da Cielo, usada pelo Conciliador para buscar vendas e
 * pagamentos da maquininha. Uma linha por organização. Tudo que é segredo (Client ID/Secret, chave HMAC, certificado
 * mTLS e a chave privada dele) fica CIFRADO com a chave do servidor (utils/cifra.ts) e nunca volta para o navegador.
 * Os campos são anuláveis porque a Cielo entrega as peças em momentos diferentes (o certificado assinado leva dias).
 */
@Entity('cielo_extc_conexoes')
@Index(['organizacaoId'], { unique: true })
export class CieloExtcConexao {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  /** 1 = produção, 2 = sandbox (a Cielo tem credenciais e certificado separados por ambiente). */
  @Column({ type: 'smallint', default: 1 })
  ambiente!: 1 | 2;

  /** Número da Matriz de Extrato (o "merchantCode" da API). Só dígitos. */
  @Column({ name: 'merchant_code', type: 'varchar', length: 20, nullable: true })
  merchantCode!: string | null;

  @Column({ name: 'client_id_cifrado', type: 'text', nullable: true })
  clientIdCifrado!: string | null;

  @Column({ name: 'client_secret_cifrado', type: 'text', nullable: true })
  clientSecretCifrado!: string | null;

  /** Final do Client ID em claro, só para a tela mostrar "terminado em ..." sem decifrar nada. */
  @Column({ name: 'client_id_final', type: 'varchar', length: 8, nullable: true })
  clientIdFinal!: string | null;

  /** Chave HMAC do X-Signature (gerada no Site Cielo, uma por estabelecimento). */
  @Column({ name: 'hmac_chave_cifrada', type: 'text', nullable: true })
  hmacChaveCifrada!: string | null;

  /** Certificado mTLS assinado pela Cielo (PEM). Não é secreto, mas fica junto da chave por simplicidade. */
  @Column({ name: 'certificado_cifrado', type: 'text', nullable: true })
  certificadoCifrado!: string | null;

  /** Chave privada do certificado (PEM). */
  @Column({ name: 'chave_privada_cifrada', type: 'text', nullable: true })
  chavePrivadaCifrada!: string | null;

  @Column({ name: 'certificado_valido_ate', type: 'timestamp', nullable: true })
  certificadoValidoAte!: Date | null;

  @Column({ name: 'certificado_assunto', type: 'varchar', length: 200, nullable: true })
  certificadoAssunto!: string | null;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;

  @UpdateDateColumn({ name: 'atualizado_em' })
  atualizadoEm!: Date;
}
