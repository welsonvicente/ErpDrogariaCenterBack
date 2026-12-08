import nodemailer from 'nodemailer';
import { EntityManager, In } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { FiscalConfiguracao, FiscalEmail, FiscalNota, TipoEmail } from '../models/Fiscal';
import { Organizacao } from '../models/Organizacao';
import { AppError } from '../utils/AppError';
import { gerarDanfeSimplificado } from '../utils/fiscal/danfe';
import { formatarCnpj, interpretarDocumento, NfeCompleta } from '../utils/fiscal/nfe';

export interface MensagemFiscal {
  from: string;
  to: string[];
  subject: string;
  text: string;
  html: string;
  attachments: Array<{ filename: string; content: Buffer; contentType: string }>;
}
export type EnviadorEmail = (mensagem: MensagemFiscal) => Promise<void>;

export const MAX_TENTATIVAS_EMAIL = 5;
const LIMITE_POR_RODADA = 20;

const moeda = (v: number | null) => (v === null ? '—' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const dataBr = (d: Date | null) => (d ? d.toLocaleDateString('pt-BR', { timeZone: 'America/Recife' }) : '—');
const escapar = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Começo (00:00 em Recife) do dia a partir do qual as rotinas automáticas valem; null = sem trava. */
export function inicioDasRotinasAutomaticas(config: Pick<FiscalConfiguracao, 'automaticoAPartirDe'>): Date | null {
  return config.automaticoAPartirDe ? new Date(`${String(config.automaticoAPartirDe).slice(0, 10)}T00:00:00-03:00`) : null;
}

/** A nota foi EMITIDA a partir da data inicial? Sem trava, sim; com trava, nota sem data de emissão não entra. */
export function dentroDaTravaDeData(config: Pick<FiscalConfiguracao, 'automaticoAPartirDe'>, nota: Pick<FiscalNota, 'dataEmissao'>): boolean {
  const inicio = inicioDasRotinasAutomaticas(config);
  if (!inicio) return true;
  return !!nota.dataEmissao && nota.dataEmissao.getTime() >= inicio.getTime();
}

export function smtpConfigurado() {
  return !!env.smtp.host && !!env.smtp.from;
}

/** Nunca guardamos/mostramos senha ou usuário do SMTP em erro: devolve só um texto curto e seguro. */
function mensagemSegura(erro: unknown): string {
  const texto = erro instanceof Error ? erro.message : 'falha desconhecida';
  return texto.replace(/\s+/g, ' ').slice(0, 300);
}

export class FiscalEmailService {
  /** Os testes trocam por um enviador falso. */
  static enviador: EnviadorEmail | undefined;

  /** Coloca a nota na fila (uma vez por nota e tipo). Roda dentro da transação que gravou a nota. */
  static async enfileirar(manager: EntityManager, config: FiscalConfiguracao, nota: FiscalNota, tipo: TipoEmail): Promise<void> {
    if (!config.enviarEmail || config.emailsDestino.length === 0) return;
    if (tipo === 'AVISO' && !config.avisarResumo) return;
    await manager
      .createQueryBuilder()
      .insert()
      .into(FiscalEmail)
      .values({ organizacaoId: config.organizacaoId, notaId: nota.id, tipo, situacao: 'PENDENTE', destinatarios: config.emailsDestino })
      .orIgnore()
      .execute();
  }

  /** Caixa do Trier: só notas COMPLETAS (com XML). Independe do envio para a gestão. Roda na transação que gravou a nota. */
  static async enfileirarTrier(manager: EntityManager, config: FiscalConfiguracao, nota: FiscalNota): Promise<void> {
    if (!config.emailTrier || !nota.xml) return;
    if (!dentroDaTravaDeData(config, nota)) return; // nota anterior à data inicial das rotinas automáticas
    await manager
      .createQueryBuilder()
      .insert()
      .into(FiscalEmail)
      .values({ organizacaoId: config.organizacaoId, notaId: nota.id, tipo: 'TRIER', situacao: 'PENDENTE', destinatarios: [config.emailTrier] })
      .orIgnore()
      .execute();
  }

  /** Pedido da gestão: manda (de novo) o XML desta nota para a caixa do Trier. */
  static async solicitarEnvioTrier(organizacaoId: string, notaId: string): Promise<FiscalEmail> {
    const nota = await AppDataSource.getRepository(FiscalNota).findOne({ where: { id: notaId, organizacaoId } });
    if (!nota) throw AppError.notFound('Nota fiscal', notaId);
    const config = await AppDataSource.getRepository(FiscalConfiguracao).findOneOrFail({ where: { organizacaoId } });
    if (!config.emailTrier) throw new AppError('Cadastre o e-mail do Trier nas configurações.', 409);
    if (!nota.xml) throw new AppError('Esta nota só chegou em resumo: o XML completo ainda não está disponível para enviar ao Trier.', 409);
    if (nota.situacao !== 'AUTORIZADA') throw new AppError('Nota cancelada ou denegada não é enviada ao Trier.', 409);
    const repo = AppDataSource.getRepository(FiscalEmail);
    const existente = await repo.findOne({ where: { organizacaoId, notaId, tipo: 'TRIER' } });
    if (existente) {
      Object.assign(existente, { situacao: 'REENVIO_SOLICITADO', tentativas: 0, erro: null, destinatarios: [config.emailTrier], proximaTentativaEm: null });
      return repo.save(existente);
    }
    return repo.save(repo.create({ organizacaoId, notaId, tipo: 'TRIER', situacao: 'REENVIO_SOLICITADO', destinatarios: [config.emailTrier] }));
  }

  /** Reenvio pedido pela gestão: volta para a fila (cria o registro se a nota nunca entrou nela). */
  static async solicitarReenvio(organizacaoId: string, notaId: string): Promise<FiscalEmail> {
    const nota = await AppDataSource.getRepository(FiscalNota).findOne({ where: { id: notaId, organizacaoId } });
    if (!nota) throw AppError.notFound('Nota fiscal', notaId);
    const config = await AppDataSource.getRepository(FiscalConfiguracao).findOneOrFail({ where: { organizacaoId } });
    if (config.emailsDestino.length === 0) throw new AppError('Cadastre ao menos um e-mail de destino nas configurações.', 409);
    const tipo: TipoEmail = nota.tipoDocumento === 'COMPLETA' ? 'XML' : 'AVISO';
    const repo = AppDataSource.getRepository(FiscalEmail);
    const existente = await repo.findOne({ where: { organizacaoId, notaId, tipo } });
    if (existente) {
      existente.situacao = 'REENVIO_SOLICITADO';
      existente.tentativas = 0;
      existente.erro = null;
      existente.destinatarios = config.emailsDestino;
      existente.proximaTentativaEm = null;
      return repo.save(existente);
    }
    return repo.save(repo.create({ organizacaoId, notaId, tipo, situacao: 'REENVIO_SOLICITADO', destinatarios: config.emailsDestino }));
  }

  static async reenviarFalhos(organizacaoId: string): Promise<number> {
    const r = await AppDataSource.getRepository(FiscalEmail).update({ organizacaoId, situacao: 'FALHOU' }, { situacao: 'REENVIO_SOLICITADO', tentativas: 0, proximaTentativaEm: null });
    return r.affected ?? 0;
  }

  /** Esvazia a fila: pendentes, reenvios pedidos e falhas cuja hora de tentar de novo já chegou. */
  static async processarFila(organizacaoId: string, agora = new Date()): Promise<{ enviados: number; falhas: number; aguardandoSmtp: boolean }> {
    const resultado = { enviados: 0, falhas: 0, aguardandoSmtp: false };
    if (!this.enviador && !smtpConfigurado()) {
      // Sem SMTP nada é perdido: os e-mails ficam na fila e a tela de diagnóstico avisa.
      resultado.aguardandoSmtp = (await AppDataSource.getRepository(FiscalEmail).count({ where: { organizacaoId, situacao: In(['PENDENTE', 'REENVIO_SOLICITADO']) } })) > 0;
      return resultado;
    }
    const repo = AppDataSource.getRepository(FiscalEmail);
    const candidatos = await repo
      .createQueryBuilder('e')
      .where('e.organizacao_id = :organizacaoId', { organizacaoId })
      .andWhere(`(e.situacao IN ('PENDENTE','REENVIO_SOLICITADO') OR (e.situacao = 'FALHOU' AND e.proxima_tentativa_em IS NOT NULL AND e.proxima_tentativa_em <= :agora))`, { agora })
      .orderBy('e.criado_em', 'ASC')
      .limit(LIMITE_POR_RODADA)
      .getMany();
    if (candidatos.length === 0) return resultado;

    const config = await AppDataSource.getRepository(FiscalConfiguracao).findOneOrFail({ where: { organizacaoId } });
    for (const email of candidatos) {
      // "Reserva" o item: duas rodadas ao mesmo tempo não mandam o mesmo e-mail duas vezes.
      const reservado = await repo.update({ id: email.id, situacao: email.situacao }, { situacao: 'PROCESSANDO' });
      if (!reservado.affected) continue;
      try {
        const nota = await AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: { id: email.notaId } });
        const { mensagem, porLink } = await this.montarMensagem(config, nota, email);
        await this.enviar(mensagem);
        await repo.update({ id: email.id }, { situacao: 'ENVIADO', enviadoEm: new Date(), tentativas: email.tentativas + 1, erro: null, proximaTentativaEm: null, porLink });
        resultado.enviados += 1;
      } catch (erro) {
        const tentativas = email.tentativas + 1;
        const proxima = tentativas >= MAX_TENTATIVAS_EMAIL ? null : new Date(agora.getTime() + Math.min(15 * 2 ** (tentativas - 1), 240) * 60_000);
        await repo.update({ id: email.id }, { situacao: 'FALHOU', tentativas, erro: mensagemSegura(erro), proximaTentativaEm: proxima });
        logger.warn('Monitor Fiscal: falha ao enviar e-mail', { emailId: email.id, tentativas, mensagem: mensagemSegura(erro) });
        resultado.falhas += 1;
      }
    }
    return resultado;
  }

  private static async enviar(mensagem: MensagemFiscal) {
    if (this.enviador) return this.enviador(mensagem);
    const transporte = nodemailer.createTransport({
      host: env.smtp.host!,
      port: env.smtp.port,
      secure: env.smtp.secure,
      auth: env.smtp.user ? { user: env.smtp.user, pass: env.smtp.pass ?? '' } : undefined,
      connectionTimeout: 20_000,
      socketTimeout: 60_000,
    });
    try {
      await transporte.sendMail(mensagem);
    } finally {
      transporte.close();
    }
  }

  static async montarMensagem(config: FiscalConfiguracao, nota: FiscalNota, email: FiscalEmail): Promise<{ mensagem: MensagemFiscal; porLink: boolean }> {
    const numero = nota.numero ?? '—';
    if (email.tipo === 'TRIER') {
      // Mensagem enxuta para o leitor do Trier: um XML por e-mail, sem DANFE, sem link, sem aviso.
      if (!nota.xml) throw new Error('A nota não tem XML completo para enviar ao Trier.');
      const assuntoTrier = `NF-e ${numero} — ${nota.emitenteNome ?? 'Fornecedor'}`;
      return {
        porLink: false,
        mensagem: {
          from: env.smtp.from ?? 'monitor-fiscal@localhost',
          to: email.destinatarios,
          subject: assuntoTrier,
          text: `XML da NF-e ${numero} (chave ${nota.chave}) em anexo.`,
          html: `<p>XML da NF-e ${escapar(numero)} (chave ${escapar(nota.chave)}) em anexo.</p>`,
          attachments: [{ filename: `NFe${nota.chave}.xml`, content: Buffer.from(nota.xml, 'utf8'), contentType: 'application/xml' }],
        },
      };
    }
    const assunto = `NF-e ${numero} — ${nota.emitenteNome ?? 'Fornecedor'} — ${moeda(nota.valorTotal)}`;
    const organizacao = await AppDataSource.getRepository(Organizacao).findOne({ where: { id: nota.organizacaoId }, select: ['id', 'slug'] });
    const link = `${env.appUrl}/${organizacao?.slug ?? ''}/gerente/fiscal/notas?nota=${nota.id}`;
    const anexos: MensagemFiscal['attachments'] = [];
    let porLink = false;

    if (email.tipo === 'XML' && nota.xml) {
      anexos.push({ filename: `NFe${nota.chave}.xml`, content: Buffer.from(nota.xml, 'utf8'), contentType: 'application/xml' });
      if (config.anexarDanfe) {
        const completa = interpretarDocumento({ nsu: nota.nsu, schema: 'procNFe_v4.00.xsd', xml: nota.xml });
        if (completa.tipo === 'NFE_COMPLETA') {
          anexos.push({ filename: `DANFE-${nota.chave}.pdf`, content: await gerarDanfeSimplificado(completa as NfeCompleta), contentType: 'application/pdf' });
        }
      }
      const bytes = anexos.reduce((soma, a) => soma + a.content.length, 0);
      if (bytes > config.limiteAnexosMb * 1024 * 1024) {
        anexos.length = 0;
        porLink = true;
      }
    }

    const linhas: Array<[string, string]> = [
      ['Fornecedor', `${nota.emitenteNome ?? '—'} (${formatarCnpj(nota.emitenteCnpj)})`],
      ['Número / série', `${numero} / ${nota.serie ?? '—'}`],
      ['Emissão', dataBr(nota.dataEmissao)],
      ['Valor total', moeda(nota.valorTotal)],
      ['Chave de acesso', nota.chave],
    ];
    const aviso =
      email.tipo === 'AVISO'
        ? 'Chegou apenas o RESUMO desta nota na SEFAZ. O XML completo só fica disponível depois da ciência da operação; quando chegar, ele será enviado em outro e-mail.'
        : porLink
          ? 'Os anexos ficaram grandes demais para o e-mail. Baixe o XML e o DANFE pelo link privado abaixo (é preciso estar logado no PharmaMind).'
          : 'Seguem o XML da nota e o DANFE simplificado (documento de conferência; o documento fiscal é o XML).';

    const tabela = linhas.map(([r, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#666">${escapar(r)}</td><td style="padding:4px 0"><b>${escapar(v)}</b></td></tr>`).join('');
    const html = `<div style="font-family:Arial,sans-serif;color:#173C3A;max-width:620px">
      <div style="background:#173C3A;color:#fff;padding:12px 16px;border-radius:8px 8px 0 0"><b>Monitor Fiscal — Drogaria Center</b></div>
      <div style="border:1px solid #ddd;border-top:0;padding:16px;border-radius:0 0 8px 8px">
        <p style="margin-top:0">Nova nota fiscal de entrada recebida.</p>
        <table style="font-size:14px;border-collapse:collapse">${tabela}</table>
        <p style="font-size:13px">${escapar(aviso)}</p>
        ${email.tipo === 'AVISO' || porLink ? `<p><a href="${escapar(link)}" style="background:#628B00;color:#fff;padding:9px 16px;border-radius:6px;text-decoration:none;font-weight:bold">Abrir no PharmaMind</a></p>` : ''}
        <p style="font-size:11px;color:#888">Mensagem automática do PharmaMind. Não responda a este e-mail.</p>
      </div></div>`;
    const text = `${assunto}\n\n${linhas.map(([r, v]) => `${r}: ${v}`).join('\n')}\n\n${aviso}${email.tipo === 'AVISO' || porLink ? `\n\nAbrir no PharmaMind: ${link}` : ''}`;

    return { mensagem: { from: env.smtp.from ?? 'monitor-fiscal@localhost', to: email.destinatarios, subject: assunto, text, html, attachments: anexos }, porLink };
  }
}
