import { Column, CreateDateColumn, Entity, Index, JoinColumn, ManyToOne, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';
import { ItemNfe } from '../utils/fiscal/nfe';
import { Organizacao } from './Organizacao';

/**
 * Monitor Fiscal — NF-e de entrada consultadas na SEFAZ (NFeDistribuicaoDFe).
 * Nada aqui mexe em estoque ou financeiro: são só os documentos e o controle da consulta.
 */

export type SituacaoNota = 'AUTORIZADA' | 'CANCELADA' | 'DENEGADA';
/** RESUMO = só o resumo (resNFe); COMPLETA = XML completo (procNFe). O completo só chega depois da ciência da operação. */
export type TipoDocumentoNota = 'RESUMO' | 'COMPLETA';
export type SituacaoManifestacao = 'SEM_MANIFESTACAO' | 'CIENCIA' | 'CONFIRMACAO' | 'DESCONHECIMENTO' | 'NAO_REALIZADA';
export type OrigemConsulta = 'AGENDADA' | 'MANUAL';
/** DISPENSADO = nunca foi preciso enviar (ex.: aviso de resumo que perdeu o sentido porque o XML chegou antes do lote). */
export type SituacaoEmail = 'PENDENTE' | 'PROCESSANDO' | 'ENVIADO' | 'FALHOU' | 'REENVIO_SOLICITADO' | 'DISPENSADO';
/** IMEDIATO = um e-mail por nota assim que o XML chega; LOTE = um e-mail diário (no horário configurado) com todos os XML novos. */
export type ModoEnvioXml = 'IMEDIATO' | 'LOTE';
/** De onde veio o XML: SEFAZ (padrão), direto do fornecedor ou ambos (preparado para a integração futura com a caixa de entrada). */
export type OrigemNota = 'SEFAZ' | 'FORNECEDOR' | 'AMBOS';
export type OrigemEnvioLote = 'AGENDADO' | 'RETENTATIVA' | 'MANUAL' | 'IMEDIATO';
/** XML = e-mail da gestão (XML + DANFE); AVISO = só o resumo; TRIER = só o XML, para a caixa que o Trier lê. */
export type TipoEmail = 'XML' | 'AVISO' | 'TRIER';

@Entity('fiscal_configuracoes')
@Index(['organizacaoId'], { unique: true })
export class FiscalConfiguracao {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  /** CNPJ consultado (14 dígitos). */
  @Column({ type: 'varchar', length: 14 })
  cnpj!: string;

  /** Código IBGE da UF do autor (26 = PE). */
  @Column({ name: 'uf_autor', type: 'int', default: 26 })
  ufAutor!: number;

  /** 1 = produção, 2 = homologação. Nasce em homologação: produção só depois de validada pela gerência. */
  @Column({ type: 'int', default: 2 })
  ambiente!: 1 | 2;

  /** A consulta agendada só roda com isto ligado (nasce desligado). */
  @Column({ name: 'consulta_ativa', type: 'boolean', default: false })
  consultaAtiva!: boolean;

  /** Intervalo entre consultas, em minutos (mínimo 60, exigência da SEFAZ para quando não há documentos). */
  @Column({ name: 'intervalo_minutos', type: 'int', default: 60 })
  intervaloMinutos!: number;

  @Column({ name: 'emails_destino', type: 'jsonb', default: () => `'[]'` })
  emailsDestino!: string[];

  @Column({ name: 'enviar_email', type: 'boolean', default: true })
  enviarEmail!: boolean;

  /** Notas que só chegaram em resumo (sem XML) também geram um aviso por e-mail, sem anexo. */
  @Column({ name: 'avisar_resumo', type: 'boolean', default: true })
  avisarResumo!: boolean;

  @Column({ name: 'anexar_danfe', type: 'boolean', default: true })
  anexarDanfe!: boolean;

  /** Acima disso o e-mail leva um link privado em vez dos anexos (e, em lote, os XML se dividem em mais de um e-mail). */
  @Column({ name: 'limite_anexos_mb', type: 'int', default: 15 })
  limiteAnexosMb!: number;

  /** Envio dos XML à gestão: um e-mail por nota (IMEDIATO) ou um e-mail por dia com todos (LOTE, padrão). Não afeta a consulta à SEFAZ nem o e-mail do Trier. */
  @Column({ name: 'modo_envio_xml', type: 'varchar', length: 10, default: 'LOTE' })
  modoEnvioXml!: ModoEnvioXml;

  /** Hora do envio em lote, "HH:MM" no fuso de Recife (padrão 06:30). */
  @Column({ name: 'horario_envio_lote', type: 'varchar', length: 5, default: '06:30' })
  horarioEnvioLote!: string;

  /** Quando o último lote AGENDADO rodou (mesmo sem documentos): evita rodar duas vezes no mesmo horário. O envio manual não mexe nisto. */
  @Column({ name: 'ultimo_lote_em', type: 'timestamptz', nullable: true })
  ultimoLoteEm!: Date | null;

  /** Caixa de e-mail que o Trier lê para importar as NF-e de entrada: recebe SÓ o XML, um por e-mail. Vazio = não envia. */
  @Column({ name: 'email_trier', type: 'varchar', length: 160, nullable: true })
  emailTrier!: string | null;

  /**
   * Trava das rotinas AUTOMÁTICAS (ciência automática e envio ao Trier): só notas EMITIDAS a partir deste dia (AAAA-MM-DD, dia
   * de calendário em Recife). Evita que a 1ª consulta (até ~90 dias de notas) dê ciência e mande para o Trier o que já foi lançado.
   * Ações manuais não são afetadas.
   */
  @Column({ name: 'automatico_a_partir_de', type: 'date', nullable: true })
  automaticoAPartirDe!: string | null;

  /** Ciência da operação automática (nasce desligada). */
  @Column({ name: 'ciencia_automatica', type: 'boolean', default: false })
  cienciaAutomatica!: boolean;

  /** Último NSU processado (15 dígitos). Só avança depois que os documentos foram gravados. */
  @Column({ name: 'ult_nsu', type: 'varchar', length: 15, default: '000000000000000' })
  ultNsu!: string;

  @Column({ name: 'max_nsu', type: 'varchar', length: 15, default: '000000000000000' })
  maxNsu!: string;

  /** Não consultar antes disto (cStat 137 → +1 h). */
  @Column({ name: 'proxima_consulta_em', type: 'timestamptz', nullable: true })
  proximaConsultaEm!: Date | null;

  /** Bloqueio por consumo indevido (cStat 656). */
  @Column({ name: 'bloqueado_ate', type: 'timestamptz', nullable: true })
  bloqueadoAte!: Date | null;

  @Column({ name: 'ultima_consulta_em', type: 'timestamptz', nullable: true })
  ultimaConsultaEm!: Date | null;

  @Column({ name: 'ultimo_cstat', type: 'int', nullable: true })
  ultimoCstat!: number | null;

  @Column({ name: 'ultimo_motivo', type: 'text', nullable: true })
  ultimoMotivo!: string | null;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;

  @UpdateDateColumn({ name: 'atualizado_em' })
  atualizadoEm!: Date;
}

/** Certificado A1 cifrado (AES-256-GCM). O arquivo e a senha nunca saem do servidor. */
@Entity('fiscal_certificados')
@Index(['organizacaoId', 'ativo'])
export class FiscalCertificado {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ name: 'pfx_cifrado', type: 'text' })
  pfxCifrado!: string;

  @Column({ name: 'senha_cifrada', type: 'text' })
  senhaCifrada!: string;

  @Column({ type: 'varchar', length: 200 })
  titular!: string;

  @Column({ type: 'varchar', length: 14, nullable: true })
  cnpj!: string | null;

  @Column({ name: 'valido_de', type: 'timestamptz' })
  validoDe!: Date;

  @Column({ name: 'valido_ate', type: 'timestamptz' })
  validoAte!: Date;

  @Column({ type: 'boolean', default: true })
  ativo!: boolean;

  @Column({ name: 'enviado_por', type: 'varchar', length: 160, nullable: true })
  enviadoPor!: string | null;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;
}

@Entity('fiscal_notas')
@Index(['organizacaoId', 'chave'], { unique: true })
@Index(['organizacaoId', 'dataEmissao'])
@Index(['organizacaoId', 'emitenteCnpj'])
export class FiscalNota {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ type: 'varchar', length: 44 })
  chave!: string;

  @Column({ type: 'varchar', length: 15 })
  nsu!: string;

  @Column({ name: 'tipo_documento', type: 'varchar', length: 10 })
  tipoDocumento!: TipoDocumentoNota;

  @Column({ type: 'varchar', length: 12, default: 'AUTORIZADA' })
  situacao!: SituacaoNota;

  @Column({ name: 'emitente_cnpj', type: 'varchar', length: 14, nullable: true })
  emitenteCnpj!: string | null;

  @Column({ name: 'emitente_nome', type: 'varchar', length: 200, nullable: true })
  emitenteNome!: string | null;

  @Column({ type: 'varchar', length: 12, nullable: true })
  numero!: string | null;

  @Column({ type: 'varchar', length: 5, nullable: true })
  serie!: string | null;

  @Column({ name: 'data_emissao', type: 'timestamptz', nullable: true })
  dataEmissao!: Date | null;

  @Column({ name: 'data_autorizacao', type: 'timestamptz', nullable: true })
  dataAutorizacao!: Date | null;

  @Column({ name: 'valor_total', type: 'numeric', precision: 14, scale: 2, nullable: true, transformer: { to: (v: number | null) => v, from: (v: string | null) => (v === null ? null : Number(v)) } })
  valorTotal!: number | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  protocolo!: string | null;

  /** XML completo (procNFe), como veio da SEFAZ. Só existe quando a nota chegou completa. */
  @Column({ type: 'text', nullable: true })
  xml!: string | null;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  itens!: ItemNfe[];

  @Column({ name: 'cancelada_em', type: 'timestamptz', nullable: true })
  canceladaEm!: Date | null;

  @Column({ type: 'varchar', length: 20, default: 'SEM_MANIFESTACAO' })
  manifestacao!: SituacaoManifestacao;

  /** Quem entregou o XML. Só 'SEFAZ' entra no envio em lote: 'FORNECEDOR'/'AMBOS' (integração futura com a caixa de entrada) já chegaram por e-mail. */
  @Column({ type: 'varchar', length: 12, default: 'SEFAZ' })
  origem!: OrigemNota;

  /** Ainda não vista por ninguém da gestão. */
  @Column({ type: 'boolean', default: false })
  lida!: boolean;

  @Column({ type: 'text', nullable: true })
  observacao!: string | null;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;

  @UpdateDateColumn({ name: 'atualizado_em' })
  atualizadoEm!: Date;
}

@Entity('fiscal_eventos')
@Index(['organizacaoId', 'chave', 'tipoEvento', 'sequencia'], { unique: true })
export class FiscalEvento {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ type: 'varchar', length: 44 })
  chave!: string;

  @Column({ name: 'tipo_evento', type: 'varchar', length: 6 })
  tipoEvento!: string;

  @Column({ type: 'int', default: 1 })
  sequencia!: number;

  @Column({ type: 'varchar', length: 200, default: '' })
  descricao!: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  protocolo!: string | null;

  @Column({ name: 'data_evento', type: 'timestamptz', nullable: true })
  dataEvento!: Date | null;

  @Column({ type: 'varchar', length: 15 })
  nsu!: string;

  @Column({ type: 'text' })
  xml!: string;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;
}

/** Histórico de consultas à SEFAZ (também serve de log/diagnóstico: nunca guarda certificado nem senha). */
@Entity('fiscal_consultas')
@Index(['organizacaoId', 'iniciadaEm'])
export class FiscalConsulta {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ type: 'varchar', length: 10 })
  origem!: OrigemConsulta;

  @Column({ type: 'int' })
  ambiente!: number;

  @Column({ name: 'iniciada_em', type: 'timestamptz' })
  iniciadaEm!: Date;

  @Column({ name: 'terminou_em', type: 'timestamptz', nullable: true })
  terminouEm!: Date | null;

  @Column({ name: 'nsu_inicial', type: 'varchar', length: 15 })
  nsuInicial!: string;

  @Column({ name: 'nsu_final', type: 'varchar', length: 15 })
  nsuFinal!: string;

  @Column({ name: 'max_nsu', type: 'varchar', length: 15, nullable: true })
  maxNsu!: string | null;

  /** Quantas chamadas à SEFAZ essa execução fez. */
  @Column({ type: 'int', default: 0 })
  chamadas!: number;

  @Column({ type: 'int', nullable: true })
  cstat!: number | null;

  @Column({ type: 'text', nullable: true })
  motivo!: string | null;

  @Column({ type: 'int', default: 0 })
  documentos!: number;

  @Column({ name: 'notas_novas', type: 'int', default: 0 })
  notasNovas!: number;

  @Column({ type: 'int', default: 0 })
  eventos!: number;

  @Column({ type: 'int', default: 0 })
  cancelamentos!: number;

  /** Documentos que a SEFAZ entregou de novo (a nota já estava guardada): não foram cadastrados nem enviados outra vez. */
  @Column({ type: 'int', default: 0 })
  duplicados!: number;

  @Column({ type: 'boolean', default: true })
  sucesso!: boolean;

  @Column({ type: 'text', nullable: true })
  erro!: string | null;
}

/** Fila de e-mails. Uma linha por nota e tipo — nunca manda a mesma nota duas vezes sozinho. */
@Entity('fiscal_emails')
@Index(['organizacaoId', 'notaId', 'tipo'], { unique: true })
@Index(['organizacaoId', 'situacao'])
export class FiscalEmail {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @ManyToOne(() => FiscalNota, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'nota_id' })
  nota!: FiscalNota;

  @Column({ name: 'nota_id' })
  notaId!: string;

  @Column({ type: 'varchar', length: 6 })
  tipo!: TipoEmail;

  @Column({ type: 'varchar', length: 20, default: 'PENDENTE' })
  situacao!: SituacaoEmail;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  destinatarios!: string[];

  @Column({ type: 'int', default: 0 })
  tentativas!: number;

  @Column({ name: 'proxima_tentativa_em', type: 'timestamptz', nullable: true })
  proximaTentativaEm!: Date | null;

  @Column({ name: 'enviado_em', type: 'timestamptz', nullable: true })
  enviadoEm!: Date | null;

  /** Foi por link (anexos grandes demais) em vez de anexo? */
  @Column({ name: 'por_link', type: 'boolean', default: false })
  porLink!: boolean;

  @Column({ type: 'text', nullable: true })
  erro!: string | null;

  /** O último e-mail (registro em `fiscal_envios_lote`) em que este documento foi (ou tentou ir). */
  @Column({ name: 'lote_id', type: 'uuid', nullable: true })
  loteId!: string | null;

  /** Quando foi reservado para envio: uma reserva velha demais indica um envio interrompido (ver FiscalEnvioXmlService). */
  @Column({ name: 'reservado_em', type: 'timestamptz', nullable: true })
  reservadoEm!: Date | null;

  @CreateDateColumn({ name: 'criado_em' })
  criadoEm!: Date;

  @UpdateDateColumn({ name: 'atualizado_em' })
  atualizadoEm!: Date;
}

export interface ItemEnvioLote {
  emailId: string;
  notaId: string;
  chave: string;
  numero: string | null;
  emitenteNome: string | null;
  valorTotal: number | null;
  tipo: TipoEmail;
  /** ANEXADO = XML em anexo; LINK = grande demais, só o link; RESUMO = só avisado (sem XML ainda). */
  resultado: 'ANEXADO' | 'LINK' | 'RESUMO';
}

/**
 * Histórico dos e-mails de XML enviados (ou tentados) à gestão: uma linha por mensagem. Uma execução que se divide por tamanho
 * gera várias linhas com o mesmo `execucaoId`. É o registro de cada tentativa e do seu resultado; o estado de cada documento fica
 * em `fiscal_emails`.
 */
@Entity('fiscal_envios_lote')
@Index(['organizacaoId', 'iniciadoEm'])
@Index(['organizacaoId', 'execucaoId'])
export class FiscalEnvioLote {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ name: 'execucao_id', type: 'uuid' })
  execucaoId!: string;

  @Column({ type: 'varchar', length: 12 })
  origem!: OrigemEnvioLote;

  /** Modo de envio que estava configurado na hora. */
  @Column({ type: 'varchar', length: 10 })
  modo!: ModoEnvioXml;

  @Column({ type: 'int', default: 1 })
  parte!: number;

  @Column({ type: 'int', default: 1 })
  partes!: number;

  @Column({ type: 'varchar', length: 10 })
  situacao!: 'ENVIADO' | 'FALHOU';

  @Column({ type: 'jsonb', default: () => `'[]'` })
  destinatarios!: string[];

  @Column({ type: 'varchar', length: 300 })
  assunto!: string;

  /** Quantos XML foram ANEXADOS neste e-mail. */
  @Column({ type: 'int', default: 0 })
  quantidade!: number;

  @Column({ name: 'tamanho_bytes', type: 'int', default: 0 })
  tamanhoBytes!: number;

  @Column({ type: 'jsonb', default: () => `'[]'` })
  itens!: ItemEnvioLote[];

  @Column({ type: 'text', nullable: true })
  erro!: string | null;

  @Column({ name: 'iniciado_em', type: 'timestamptz' })
  iniciadoEm!: Date;

  @Column({ name: 'concluido_em', type: 'timestamptz', nullable: true })
  concluidoEm!: Date | null;
}

export type TipoManifestacaoNota = 'CIENCIA' | 'CONFIRMACAO' | 'DESCONHECIMENTO' | 'NAO_REALIZADA';
export type SituacaoEnvioManifestacao = 'REGISTRADA' | 'REJEITADA' | 'FALHOU';

/**
 * Histórico das manifestações do destinatário enviadas por aqui: quem pediu (ou se foi a ciência automática),
 * o que a SEFAZ respondeu e o protocolo. Guarda o XML enviado/recebido para auditoria (nunca o certificado).
 */
@Entity('fiscal_manifestacoes')
@Index(['organizacaoId', 'chave'])
@Index(['organizacaoId', 'enviadoEm'])
export class FiscalManifestacao {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @ManyToOne(() => Organizacao, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'organizacao_id' })
  organizacao!: Organizacao;

  @Column({ name: 'organizacao_id' })
  organizacaoId!: string;

  @Column({ name: 'nota_id', type: 'uuid', nullable: true })
  notaId!: string | null;

  @Column({ type: 'varchar', length: 44 })
  chave!: string;

  @Column({ type: 'varchar', length: 16 })
  tipo!: TipoManifestacaoNota;

  @Column({ name: 'tipo_evento', type: 'varchar', length: 6 })
  tipoEvento!: string;

  @Column({ type: 'int', default: 1 })
  sequencia!: number;

  @Column({ type: 'varchar', length: 10 })
  origem!: 'MANUAL' | 'AUTOMATICA';

  @Column({ type: 'varchar', length: 12 })
  situacao!: SituacaoEnvioManifestacao;

  @Column({ type: 'int', nullable: true })
  cstat!: number | null;

  @Column({ type: 'text', nullable: true })
  motivo!: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true })
  protocolo!: string | null;

  /** Só na "operação não realizada". */
  @Column({ type: 'text', nullable: true })
  justificativa!: string | null;

  @Column({ type: 'int' })
  ambiente!: number;

  /** Nome de quem manifestou (vazio na ciência automática). */
  @Column({ name: 'usuario_nome', type: 'varchar', length: 160, nullable: true })
  usuarioNome!: string | null;

  @Column({ name: 'enviado_em', type: 'timestamptz' })
  enviadoEm!: Date;

  @Column({ name: 'xml_enviado', type: 'text', nullable: true })
  xmlEnviado!: string | null;

  @Column({ name: 'xml_retorno', type: 'text', nullable: true })
  xmlRetorno!: string | null;
}
