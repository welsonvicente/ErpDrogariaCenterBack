import crypto from 'crypto';
import { AppDataSource } from '../config/data-source';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { FiscalConfiguracao, FiscalEmail, FiscalEnvioLote, FiscalNota, ItemEnvioLote, OrigemEnvioLote } from '../models/Fiscal';
import { Organizacao } from '../models/Organizacao';
import { AppError } from '../utils/AppError';
import { diaEmRecife, instanteDoHorario, loteDevido, proximoLote } from '../utils/fiscal/horarioLote';
import { formatarCnpj } from '../utils/fiscal/nfe';
import { FiscalConfigService } from './FiscalConfigService';
import { dataBr, escapar, esperaDaTentativa, FiscalEmailService, MAX_TENTATIVAS_EMAIL, mensagemSegura, MensagemFiscal, moeda, smtpConfigurado } from './FiscalEmailService';

/** Teto de anexos por e-mail, além do limite de tamanho: um lote enorme se divide em vários e-mails legíveis. */
export const MAX_ANEXOS_POR_EMAIL = 100;

export type MotivoSemEnvio = 'SEM_DOCUMENTOS' | 'SEM_DESTINATARIO' | 'AGUARDANDO_SMTP' | 'DESLIGADO' | 'JA_EXECUTADO' | 'EM_EXECUCAO';

export interface ResultadoLote {
  origem: 'AGENDADO' | 'RETENTATIVA' | 'MANUAL';
  execucaoId: string | null;
  /** Quantos e-mails saíram (um por parte). */
  emails: number;
  /** Quantos XML foram enviados (anexados ou por link). */
  xmlEnviados: number;
  /** Quantos avisos de resumo foram junto no corpo do e-mail. */
  avisos: number;
  /** Quantos XML ficaram pendentes por falha de envio. */
  falhas: number;
  motivo: MotivoSemEnvio | null;
  mensagem: string;
}

interface Documento {
  email: FiscalEmail;
  nota: FiscalNota;
  bytes: number;
}

const COLUNAS_NOTA = ['n.id', 'n.chave', 'n.numero', 'n.emitenteNome', 'n.emitenteCnpj', 'n.valorTotal', 'n.xml', 'n.tipoDocumento', 'n.situacao', 'n.dataEmissao', 'n.origem'];

/**
 * Reparte os documentos em e-mails que cabem no limite de tamanho (e no teto de anexos). Um documento que sozinho já passa
 * do limite não vai anexado: vai por link, no mesmo e-mail (`grandes`). A ordem de chegada é mantida.
 */
export function dividirEmGrupos<T extends { bytes: number }>(docs: T[], limiteBytes: number, maxAnexos = MAX_ANEXOS_POR_EMAIL): { grupos: T[][]; grandes: T[] } {
  const grupos: T[][] = [];
  const grandes: T[] = [];
  let atual: T[] = [];
  let bytes = 0;
  for (const doc of docs) {
    if (doc.bytes > limiteBytes) {
      grandes.push(doc);
      continue;
    }
    if (atual.length > 0 && (bytes + doc.bytes > limiteBytes || atual.length >= maxAnexos)) {
      grupos.push(atual);
      atual = [];
      bytes = 0;
    }
    atual.push(doc);
    bytes += doc.bytes;
  }
  if (atual.length > 0) grupos.push(atual);
  return { grupos, grandes };
}

const horaBr = (d: Date) => d.toLocaleString('pt-BR', { timeZone: 'America/Recife', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function montarMensagemLote(args: {
  destinatarios: string[];
  agora: Date;
  parte: number;
  partes: number;
  anexados: Documento[];
  porLink: Documento[];
  avisos: Documento[];
  linkDaNota: (notaId: string) => string;
}): MensagemFiscal {
  const { destinatarios, agora, parte, partes, anexados, porLink, avisos, linkDaNota } = args;
  const totalXml = anexados.length + porLink.length;
  const sufixo = partes > 1 ? ` (parte ${parte}/${partes})` : '';
  const assunto = `Drogaria Center | XML de NF-e | ${dataBr(agora)} | ${totalXml} documento${totalXml === 1 ? '' : 's'}${sufixo}`;

  const linha = (d: Documento) => ({
    fornecedor: `${d.nota.emitenteNome ?? '—'} (${formatarCnpj(d.nota.emitenteCnpj)})`,
    numero: d.nota.numero ?? '—',
    chave: d.nota.chave,
    valor: moeda(d.nota.valorTotal),
    cancelada: d.nota.situacao === 'CANCELADA',
  });
  const tabela = (docs: Documento[]) =>
    `<table style="font-size:13px;border-collapse:collapse;width:100%"><thead><tr style="text-align:left;color:#666"><th style="padding:4px 8px 4px 0">Fornecedor</th><th style="padding:4px 8px">NF</th><th style="padding:4px 8px">Valor</th><th style="padding:4px 0">Chave de acesso</th></tr></thead><tbody>${docs
      .map((d) => {
        const l = linha(d);
        return `<tr><td style="padding:3px 8px 3px 0">${escapar(l.fornecedor)}</td><td style="padding:3px 8px">${escapar(l.numero)}${l.cancelada ? ' <b>(cancelada)</b>' : ''}</td><td style="padding:3px 8px">${escapar(l.valor)}</td><td style="padding:3px 0;font-family:monospace;font-size:11px">${escapar(l.chave)}</td></tr>`;
      })
      .join('')}</tbody></table>`;
  const texto = (docs: Documento[]) =>
    docs
      .map((d) => {
        const l = linha(d);
        return `- NF ${l.numero}${l.cancelada ? ' (cancelada)' : ''} | ${l.fornecedor} | ${l.valor} | ${l.chave}`;
      })
      .join('\n');

  const secoesHtml: string[] = [];
  const secoesTexto: string[] = [];
  if (anexados.length) {
    secoesHtml.push(`<p style="margin:14px 0 4px"><b>XML anexados (${anexados.length})</b></p>${tabela(anexados)}`);
    secoesTexto.push(`XML anexados (${anexados.length}):\n${texto(anexados)}`);
  }
  if (porLink.length) {
    secoesHtml.push(
      `<p style="margin:14px 0 4px"><b>Não foram anexados (${porLink.length})</b> — o arquivo é grande demais para o e-mail. Baixe pelo link privado (é preciso estar logado no PharmaMind):</p>${tabela(porLink)}<ul style="font-size:12px">${porLink
        .map((d) => `<li><a href="${escapar(linkDaNota(d.nota.id))}">NF ${escapar(d.nota.numero ?? '—')}</a></li>`)
        .join('')}</ul>`,
    );
    secoesTexto.push(`Não foram anexados (${porLink.length}) — arquivo grande demais; baixe pelo PharmaMind:\n${porLink.map((d) => `- NF ${d.nota.numero ?? '—'}: ${linkDaNota(d.nota.id)}`).join('\n')}`);
  }
  if (avisos.length) {
    secoesHtml.push(`<p style="margin:14px 0 4px"><b>Notas que só chegaram em resumo (${avisos.length})</b> — o XML completo ainda não está disponível (depende da ciência da operação); quando chegar, entra em um próximo envio.</p>${tabela(avisos)}`);
    secoesTexto.push(`Notas que só chegaram em resumo (${avisos.length}) — XML ainda indisponível:\n${texto(avisos)}`);
  }

  const html = `<div style="font-family:Arial,sans-serif;color:#173C3A;max-width:760px">
    <div style="background:#173C3A;color:#fff;padding:12px 16px;border-radius:8px 8px 0 0"><b>Monitor Fiscal — Drogaria Center</b></div>
    <div style="border:1px solid #ddd;border-top:0;padding:16px;border-radius:0 0 8px 8px">
      <p style="margin-top:0">Envio de XML de NF-e de ${escapar(horaBr(agora))}${partes > 1 ? ` — parte ${parte} de ${partes}` : ''}.</p>
      <p style="font-size:14px"><b>${totalXml}</b> documento${totalXml === 1 ? '' : 's'} neste e-mail${anexados.length ? `, <b>${anexados.length}</b> XML anexado${anexados.length === 1 ? '' : 's'} (um arquivo por nota fiscal)` : ''}.</p>
      ${secoesHtml.join('\n')}
      <p style="font-size:11px;color:#888;margin-top:16px">Mensagem automática do PharmaMind. Não responda a este e-mail.</p>
    </div></div>`;
  const text = `${assunto}\n\nEnvio de XML de NF-e de ${horaBr(agora)}${partes > 1 ? ` — parte ${parte} de ${partes}` : ''}.\n${totalXml} documento(s) neste e-mail; ${anexados.length} XML anexado(s), um arquivo por nota fiscal.\n\n${secoesTexto.join('\n\n')}`;

  return {
    from: env.smtp.from ?? 'monitor-fiscal@localhost',
    to: destinatarios,
    subject: assunto,
    text,
    html,
    attachments: anexados.map((d) => ({ filename: `NFe${d.nota.chave}.xml`, content: Buffer.from(d.nota.xml!, 'utf8'), contentType: 'application/xml' })),
  };
}

export class FiscalEnvioXmlService {
  private static emExecucao = new Set<string>();

  /**
   * Rotina do agendador (a cada poucos minutos): no modo LOTE, roda o lote do dia quando o horário configurado já passou e ainda
   * não rodou, e reenvia o que falhou quando chegou a hora da nova tentativa. No modo IMEDIATO não faz nada aqui (a fila
   * individual cuida). Nunca lança por falha de e-mail.
   */
  static async executarSeDevido(organizacaoId: string, agora = new Date()): Promise<ResultadoLote | null> {
    const config = await AppDataSource.getRepository(FiscalConfiguracao).findOne({ where: { organizacaoId } });
    if (!config || config.modoEnvioXml !== 'LOTE') return null;
    if (loteDevido(config, agora)) return this.executar(organizacaoId, 'AGENDADO', agora);
    const falhasVencidas = await AppDataSource.getRepository(FiscalEmail)
      .createQueryBuilder('e')
      .where('e.organizacao_id = :organizacaoId', { organizacaoId })
      .andWhere(`e.tipo IN ('XML','AVISO') AND e.situacao = 'FALHOU' AND e.proxima_tentativa_em IS NOT NULL AND e.proxima_tentativa_em <= :agora`, { agora })
      .getCount();
    return falhasVencidas > 0 ? this.executar(organizacaoId, 'RETENTATIVA', agora) : null;
  }

  /**
   * Reúne os XML pendentes e manda em UM e-mail (ou em mais de um, só se passar do limite de tamanho), cada XML anexado
   * individualmente, sem ZIP. Nunca reenvia o que já foi enviado com sucesso. `MANUAL` ("Enviar XML agora") não altera o
   * horário do próximo lote agendado.
   */
  static async executar(organizacaoId: string, origem: ResultadoLote['origem'], agora = new Date()): Promise<ResultadoLote> {
    if (this.emExecucao.has(organizacaoId)) return this.semEnvio(origem, 'EM_EXECUCAO', 'Já existe um envio de XML em andamento.');
    this.emExecucao.add(organizacaoId);
    try {
      return await this.executarSemTrava(organizacaoId, origem, agora);
    } finally {
      this.emExecucao.delete(organizacaoId);
    }
  }

  private static semEnvio(origem: ResultadoLote['origem'], motivo: MotivoSemEnvio, mensagem: string): ResultadoLote {
    return { origem, execucaoId: null, emails: 0, xmlEnviados: 0, avisos: 0, falhas: 0, motivo, mensagem };
  }

  private static async executarSemTrava(organizacaoId: string, origem: ResultadoLote['origem'], agora: Date): Promise<ResultadoLote> {
    const configs = AppDataSource.getRepository(FiscalConfiguracao);
    const emails = AppDataSource.getRepository(FiscalEmail);
    const config = await FiscalConfigService.obterOuCriar(organizacaoId);

    if (origem !== 'MANUAL' && !config.enviarEmail) return this.semEnvio(origem, 'DESLIGADO', 'O envio de e-mail está desligado nas configurações.');
    if (!FiscalEmailService.enviador && !smtpConfigurado()) {
      if (origem === 'MANUAL') throw new AppError('O envio de e-mails (SMTP) ainda não foi configurado no servidor.', 409);
      return this.semEnvio(origem, 'AGUARDANDO_SMTP', 'SMTP não configurado: os XML ficam pendentes.');
    }
    const destinatarios = config.emailsDestino;
    if (destinatarios.length === 0) {
      if (origem === 'MANUAL') throw new AppError('Cadastre ao menos um e-mail de destino nas configurações.', 409);
      return this.semEnvio(origem, 'SEM_DESTINATARIO', 'Nenhum e-mail de destino cadastrado.');
    }

    await FiscalEmailService.recuperarReservasAntigas(organizacaoId, agora);
    await FiscalEmailService.dispensarAvisosSuperados(organizacaoId);

    if (origem === 'AGENDADO') {
      // Quem "pega" o horário de hoje é uma atualização condicional: dois processos ao mesmo tempo não rodam o mesmo lote.
      const hoje = instanteDoHorario(diaEmRecife(agora), config.horarioEnvioLote);
      const pegou = await configs
        .createQueryBuilder()
        .update(FiscalConfiguracao)
        .set({ ultimoLoteEm: agora })
        .where('id = :id', { id: config.id })
        .andWhere('(ultimo_lote_em IS NULL OR ultimo_lote_em < :hoje)', { hoje })
        .execute();
      if (!pegou.affected) return this.semEnvio(origem, 'JA_EXECUTADO', 'O lote deste horário já foi executado.');
    }

    // ---- quem entra: só o que ainda NÃO foi enviado com sucesso e veio da SEFAZ
    const consulta = emails
      .createQueryBuilder('e')
      .innerJoin('e.nota', 'n')
      .addSelect(COLUNAS_NOTA)
      .where('e.organizacao_id = :organizacaoId', { organizacaoId })
      .andWhere(`e.tipo IN ('XML','AVISO')`)
      .andWhere(`n.origem = 'SEFAZ'`);
    if (origem === 'MANUAL') consulta.andWhere(`e.situacao IN ('PENDENTE','FALHOU')`);
    else if (origem === 'AGENDADO') consulta.andWhere(`(e.situacao = 'PENDENTE' OR (e.situacao = 'FALHOU' AND e.proxima_tentativa_em IS NOT NULL AND e.proxima_tentativa_em <= :agora))`, { agora });
    else consulta.andWhere(`e.situacao = 'FALHOU' AND e.proxima_tentativa_em IS NOT NULL AND e.proxima_tentativa_em <= :agora`, { agora });
    const candidatos = await consulta.orderBy('n.data_emissao', 'ASC', 'NULLS LAST').addOrderBy('e.criado_em', 'ASC').getMany();

    // XML sem o arquivo (não deveria acontecer): vira falha visível, sem tentar de novo sozinho.
    const semArquivo = candidatos.filter((e) => e.tipo === 'XML' && !e.nota.xml);
    if (semArquivo.length) {
      await emails
        .createQueryBuilder()
        .update(FiscalEmail)
        .set({ situacao: 'FALHOU', erro: 'A nota não tem o XML completo para enviar.', proximaTentativaEm: null })
        .where('id IN (:...ids)', { ids: semArquivo.map((e) => e.id) })
        .execute();
    }
    const xmlCandidatos = candidatos.filter((e) => e.tipo === 'XML' && e.nota.xml);
    const avisoCandidatos = candidatos.filter((e) => e.tipo === 'AVISO');
    if (xmlCandidatos.length === 0) return this.semEnvio(origem, 'SEM_DOCUMENTOS', 'Não existem novos XML disponíveis para envio.');

    // ---- reserva (atômica, por documento): outro processo nunca pega o mesmo XML
    const ids = [...xmlCandidatos, ...avisoCandidatos].map((e) => e.id);
    const reservaRaw = await emails
      .createQueryBuilder()
      .update(FiscalEmail)
      .set({ situacao: 'PROCESSANDO', reservadoEm: agora })
      .where('id IN (:...ids)', { ids })
      .andWhere(`situacao IN ('PENDENTE','FALHOU')`)
      .returning('id')
      .execute();
    const reservados = new Set((reservaRaw.raw as Array<{ id: string }>).map((r) => r.id));
    const paraDoc = (e: FiscalEmail): Documento => ({ email: e, nota: e.nota, bytes: e.nota.xml ? Buffer.byteLength(e.nota.xml, 'utf8') : 0 });
    const docs = xmlCandidatos.filter((e) => reservados.has(e.id)).map(paraDoc);
    const avisos = avisoCandidatos.filter((e) => reservados.has(e.id)).map(paraDoc);
    if (docs.length === 0) {
      // Só havia avisos (ou outro processo reservou tudo): devolve os avisos reservados e não manda e-mail sem XML.
      if (avisos.length) await this.devolver(avisos.map((a) => a.email.id));
      return this.semEnvio(origem, 'SEM_DOCUMENTOS', 'Não existem novos XML disponíveis para envio.');
    }

    // ---- divide por tamanho e envia
    const organizacao = await AppDataSource.getRepository(Organizacao).findOne({ where: { id: organizacaoId }, select: ['id', 'slug'] });
    const linkDaNota = (notaId: string) => `${env.appUrl}/${organizacao?.slug ?? ''}/gerente/fiscal/notas?nota=${notaId}`;
    const { grupos: gruposAnexos, grandes } = dividirEmGrupos(docs, config.limiteAnexosMb * 1024 * 1024);
    const grupos = gruposAnexos.length ? gruposAnexos : [[]];
    const execucaoId = crypto.randomUUID();
    const resultado: ResultadoLote = { origem, execucaoId, emails: 0, xmlEnviados: 0, avisos: 0, falhas: 0, motivo: null, mensagem: '' };

    for (let i = 0; i < grupos.length; i++) {
      const anexados = grupos[i];
      const porLink = i === 0 ? grandes : [];
      const avisosDaParte = i === 0 ? avisos : [];
      const iniciadoEm = new Date();
      const itens: ItemEnvioLote[] = [
        ...anexados.map((d) => this.item(d, 'ANEXADO')),
        ...porLink.map((d) => this.item(d, 'LINK')),
        ...avisosDaParte.map((d) => this.item(d, 'RESUMO')),
      ];
      let mensagem: MensagemFiscal | null = null;
      let erro: string | null = null;
      try {
        mensagem = montarMensagemLote({ destinatarios, agora: iniciadoEm, parte: i + 1, partes: grupos.length, anexados, porLink, avisos: avisosDaParte, linkDaNota });
        await FiscalEmailService.enviar(mensagem);
      } catch (falha) {
        erro = mensagemSegura(falha);
      }
      const registro = await this.registrar({ organizacaoId, execucaoId, origem, modo: config.modoEnvioXml, parte: i + 1, partes: grupos.length, destinatarios, mensagem, itens, anexados, erro, iniciadoEm });
      const todos = [...anexados, ...porLink, ...avisosDaParte];
      if (erro === null) {
        const comAnexo = [...anexados, ...avisosDaParte].map((d) => d.email.id);
        const comLink = porLink.map((d) => d.email.id);
        const marcar = (idsDoGrupo: string[], link: boolean) =>
          idsDoGrupo.length
            ? emails
                .createQueryBuilder()
                .update(FiscalEmail)
                .set({ situacao: 'ENVIADO', enviadoEm: new Date(), tentativas: () => 'tentativas + 1', erro: null, proximaTentativaEm: null, porLink: link, reservadoEm: null, loteId: registro })
                .where('id IN (:...ids)', { ids: idsDoGrupo })
                .execute()
            : Promise.resolve();
        await marcar(comAnexo, false);
        await marcar(comLink, true);
        resultado.emails += 1;
        resultado.xmlEnviados += anexados.length + porLink.length;
        resultado.avisos += avisosDaParte.length;
      } else {
        for (const d of todos) {
          const tentativas = d.email.tentativas + 1;
          const proxima = tentativas >= MAX_TENTATIVAS_EMAIL ? null : new Date(agora.getTime() + esperaDaTentativa(tentativas));
          await emails.update({ id: d.email.id }, { situacao: 'FALHOU', tentativas, erro, proximaTentativaEm: proxima, reservadoEm: null, loteId: registro });
        }
        resultado.falhas += anexados.length + porLink.length;
        logger.warn('Monitor Fiscal: falha ao enviar o lote de XML', { organizacaoId, origem, parte: i + 1, partes: grupos.length, documentos: todos.length, mensagem: erro });
      }
    }

    resultado.mensagem =
      resultado.falhas === 0
        ? `${resultado.xmlEnviados} XML enviados em ${resultado.emails} e-mail${resultado.emails === 1 ? '' : 's'}.`
        : `${resultado.xmlEnviados} XML enviados; ${resultado.falhas} continuam pendentes por falha no envio (nova tentativa automática em breve).`;
    return resultado;
  }

  private static item(d: Documento, resultado: ItemEnvioLote['resultado']): ItemEnvioLote {
    return {
      emailId: d.email.id,
      notaId: d.nota.id,
      chave: d.nota.chave,
      numero: d.nota.numero,
      emitenteNome: d.nota.emitenteNome,
      valorTotal: d.nota.valorTotal,
      tipo: d.email.tipo,
      resultado,
    };
  }

  /** Volta ao estado anterior o que foi reservado mas não vai neste envio. */
  private static async devolver(ids: string[]) {
    await AppDataSource.getRepository(FiscalEmail)
      .createQueryBuilder()
      .update(FiscalEmail)
      .set({ situacao: 'PENDENTE', reservadoEm: null })
      .where('id IN (:...ids)', { ids })
      .andWhere(`situacao = 'PROCESSANDO'`)
      .execute();
  }

  private static async registrar(dados: {
    organizacaoId: string;
    execucaoId: string;
    origem: OrigemEnvioLote;
    modo: FiscalConfiguracao['modoEnvioXml'];
    parte: number;
    partes: number;
    destinatarios: string[];
    mensagem: MensagemFiscal | null;
    itens: ItemEnvioLote[];
    anexados: Documento[];
    erro: string | null;
    iniciadoEm: Date;
  }): Promise<string> {
    const repo = AppDataSource.getRepository(FiscalEnvioLote);
    const salvo = await repo.save(
      repo.create({
        organizacaoId: dados.organizacaoId,
        execucaoId: dados.execucaoId,
        origem: dados.origem,
        modo: dados.modo,
        parte: dados.parte,
        partes: dados.partes,
        situacao: dados.erro ? 'FALHOU' : 'ENVIADO',
        destinatarios: dados.destinatarios,
        assunto: (dados.mensagem?.subject ?? `XML de NF-e (${dados.anexados.length} documentos)`).slice(0, 300),
        quantidade: dados.erro ? 0 : dados.anexados.length,
        tamanhoBytes: dados.erro ? 0 : dados.anexados.reduce((soma, d) => soma + d.bytes, 0),
        itens: dados.itens,
        erro: dados.erro,
        iniciadoEm: dados.iniciadoEm,
        concluidoEm: new Date(),
      }),
    );
    return salvo.id;
  }

  // -------------------------------------------------------------- histórico

  /** Os e-mails de XML mais recentes (sem a lista de notas de cada um: ela vem no detalhe). */
  static async listarEnvios(organizacaoId: string, limite = 100) {
    const linhas = await AppDataSource.getRepository(FiscalEnvioLote)
      .createQueryBuilder('l')
      .select(['l.id', 'l.execucaoId', 'l.origem', 'l.modo', 'l.parte', 'l.partes', 'l.situacao', 'l.assunto', 'l.quantidade', 'l.tamanhoBytes', 'l.destinatarios', 'l.erro', 'l.iniciadoEm', 'l.concluidoEm'])
      .addSelect('jsonb_array_length(l.itens)', 'l_total_itens')
      .where('l.organizacao_id = :organizacaoId', { organizacaoId })
      .orderBy('l.iniciado_em', 'DESC')
      .addOrderBy('l.parte', 'ASC')
      .limit(Math.min(limite, 200))
      .getRawAndEntities();
    return linhas.entities.map((l, i) => ({ ...l, totalItens: Number(linhas.raw[i]?.l_total_itens ?? 0) }));
  }

  /** Um e-mail enviado: quais documentos foram e como cada um está AGORA (enviado, ainda pendente, falhou...). */
  static async obterEnvio(organizacaoId: string, id: string) {
    const lote = await AppDataSource.getRepository(FiscalEnvioLote).findOne({ where: { id, organizacaoId } });
    if (!lote) throw AppError.notFound('Envio', id);
    const atuais = lote.itens.length
      ? await AppDataSource.getRepository(FiscalEmail)
          .createQueryBuilder('e')
          .select(['e.id', 'e.situacao', 'e.tentativas', 'e.enviadoEm', 'e.erro'])
          .where('e.organizacao_id = :organizacaoId', { organizacaoId })
          .andWhere('e.id IN (:...ids)', { ids: lote.itens.map((i) => i.emailId) })
          .getMany()
      : [];
    const porId = new Map(atuais.map((e) => [e.id, e]));
    const partes = await AppDataSource.getRepository(FiscalEnvioLote)
      .createQueryBuilder('l')
      .select(['l.id', 'l.parte', 'l.situacao'])
      .where('l.organizacao_id = :organizacaoId AND l.execucao_id = :execucaoId', { organizacaoId, execucaoId: lote.execucaoId })
      .orderBy('l.parte', 'ASC')
      .getMany();
    return {
      ...lote,
      itens: lote.itens.map((i) => {
        const atual = porId.get(i.emailId);
        return { ...i, situacaoAtual: atual?.situacao ?? null, tentativas: atual?.tentativas ?? null, enviadoEm: atual?.enviadoEm ?? null, erroAtual: atual?.erro ?? null };
      }),
      partesDaExecucao: partes.map((p) => ({ id: p.id, parte: p.parte, situacao: p.situacao })),
    };
  }

  /** Quando é o próximo lote automático (só no modo LOTE). */
  static proximoEnvio(config: Pick<FiscalConfiguracao, 'modoEnvioXml' | 'horarioEnvioLote' | 'ultimoLoteEm'>, agora = new Date()): Date | null {
    return config.modoEnvioXml === 'LOTE' ? proximoLote(config, agora) : null;
  }
}
