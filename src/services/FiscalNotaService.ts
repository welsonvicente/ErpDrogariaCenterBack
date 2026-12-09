import { Brackets } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import { env } from '../config/env';
import { AtualizarNotaFiscalDTO, ListarNotasFiscaisDTO } from '../dtos/fiscal.dto';
import { FiscalConfiguracao, FiscalConsulta, FiscalEmail, FiscalEnvioLote, FiscalEvento, FiscalNota } from '../models/Fiscal';
import { AppError } from '../utils/AppError';
import { gerarDanfeSimplificado } from '../utils/fiscal/danfe';
import { interpretarDocumento, NfeCompleta } from '../utils/fiscal/nfe';
import { FiscalConfigService } from './FiscalConfigService';
import { FiscalDistribuicaoService } from './FiscalDistribuicaoService';
import { FiscalEnvioXmlService } from './FiscalEnvioXmlService';
import { FiscalManifestacaoService } from './FiscalManifestacaoService';
import { smtpConfigurado } from './FiscalEmailService';

const notas = () => AppDataSource.getRepository(FiscalNota);

type Nivel = 'verde' | 'amarelo' | 'vermelho';
const pior = (a: Nivel, b: Nivel): Nivel => (a === 'vermelho' || b === 'vermelho' ? 'vermelho' : a === 'amarelo' || b === 'amarelo' ? 'amarelo' : 'verde');

/** Início do dia/mês no fuso da loja (Recife, UTC−3, sem horário de verão). */
function inicioDoDia(agora: Date, diasAtras = 0) {
  const local = new Date(agora.getTime() - 3 * 3_600_000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - diasAtras) + 3 * 3_600_000);
}
function inicioDoMes(agora: Date) {
  const local = new Date(agora.getTime() - 3 * 3_600_000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) + 3 * 3_600_000);
}

/** Lista de notas SEM xml/itens (pesados): a tela só precisa do resumo. */
function resumoDaNota(n: FiscalNota) {
  return {
    id: n.id,
    chave: n.chave,
    numero: n.numero,
    serie: n.serie,
    emitenteCnpj: n.emitenteCnpj,
    emitenteNome: n.emitenteNome,
    dataEmissao: n.dataEmissao,
    dataAutorizacao: n.dataAutorizacao,
    valorTotal: n.valorTotal,
    situacao: n.situacao,
    tipoDocumento: n.tipoDocumento,
    manifestacao: n.manifestacao,
    lida: n.lida,
    temXml: n.tipoDocumento === 'COMPLETA',
    canceladaEm: n.canceladaEm,
    criadoEm: n.criadoEm,
  };
}

export class FiscalNotaService {
  static async listar(organizacaoId: string, filtros: ListarNotasFiscaisDTO) {
    const q = notas()
      .createQueryBuilder('n')
      .select(['n.id', 'n.chave', 'n.numero', 'n.serie', 'n.emitenteCnpj', 'n.emitenteNome', 'n.dataEmissao', 'n.dataAutorizacao', 'n.valorTotal', 'n.situacao', 'n.tipoDocumento', 'n.manifestacao', 'n.lida', 'n.canceladaEm', 'n.criadoEm'])
      .where('n.organizacao_id = :organizacaoId', { organizacaoId });
    if (filtros.situacao) q.andWhere('n.situacao = :situacao', { situacao: filtros.situacao });
    if (filtros.tipoDocumento) q.andWhere('n.tipo_documento = :tipo', { tipo: filtros.tipoDocumento });
    if (filtros.manifestacao) q.andWhere('n.manifestacao = :manifestacao', { manifestacao: filtros.manifestacao });
    if (filtros.lida) q.andWhere('n.lida = :lida', { lida: filtros.lida === 'true' });
    if (filtros.emitente) q.andWhere('n.emitente_cnpj = :emitente', { emitente: filtros.emitente.replace(/\D/g, '') });
    // Datas "de/até" são dias de calendário na loja (UTC−3).
    if (filtros.de) q.andWhere('n.data_emissao >= :de', { de: new Date(`${filtros.de}T00:00:00-03:00`) });
    if (filtros.ate) q.andWhere('n.data_emissao < :ate', { ate: new Date(new Date(`${filtros.ate}T00:00:00-03:00`).getTime() + 86_400_000) });
    if (filtros.busca) {
      const termo = filtros.busca.trim();
      const digitos = termo.replace(/\D/g, '');
      q.andWhere(
        new Brackets((b) => {
          b.where('n.emitente_nome ILIKE :like', { like: `%${termo.replace(/[%_]/g, '\\$&')}%` }).orWhere('n.numero = :numero', { numero: termo });
          if (digitos.length >= 4) b.orWhere('n.chave LIKE :chave', { chave: `%${digitos}%` }).orWhere('n.emitente_cnpj LIKE :cnpj', { cnpj: `${digitos}%` });
        }),
      );
    }
    const total = await q.getCount();
    const linhas = await q
      .orderBy('n.data_emissao', 'DESC', 'NULLS LAST')
      .addOrderBy('n.criado_em', 'DESC')
      .skip((filtros.pagina - 1) * filtros.porPagina)
      .take(filtros.porPagina)
      .getMany();
    return { total, pagina: filtros.pagina, porPagina: filtros.porPagina, notas: linhas.map(resumoDaNota) };
  }

  static async obter(organizacaoId: string, id: string) {
    const nota = await notas().findOne({ where: { id, organizacaoId } });
    if (!nota) throw AppError.notFound('Nota fiscal', id);
    const [eventos, emails, manifestacoes] = await Promise.all([
      AppDataSource.getRepository(FiscalEvento).find({ where: { organizacaoId, chave: nota.chave }, order: { dataEvento: 'ASC' }, select: ['id', 'tipoEvento', 'sequencia', 'descricao', 'protocolo', 'dataEvento', 'criadoEm'] }),
      AppDataSource.getRepository(FiscalEmail).find({ where: { organizacaoId, notaId: nota.id }, order: { criadoEm: 'DESC' } }),
      FiscalManifestacaoService.historico(organizacaoId, nota.chave),
    ]);
    const { xml, ...resto } = nota;
    return { ...resumoDaNota(nota), observacao: resto.observacao, protocolo: resto.protocolo, nsu: resto.nsu, itens: resto.itens, eventos, emails: emails.map(emailPublico), manifestacoes, tamanhoXml: xml ? Buffer.byteLength(xml) : 0 };
  }

  static async atualizar(organizacaoId: string, id: string, dados: AtualizarNotaFiscalDTO) {
    const nota = await notas().findOne({ where: { id, organizacaoId } });
    if (!nota) throw AppError.notFound('Nota fiscal', id);
    if (dados.lida !== undefined) nota.lida = dados.lida;
    if (dados.observacao !== undefined) nota.observacao = dados.observacao && dados.observacao.length > 0 ? dados.observacao : null;
    await notas().save(nota);
    return this.obter(organizacaoId, id);
  }

  static async marcarTodasComoLidas(organizacaoId: string) {
    const r = await notas().update({ organizacaoId, lida: false }, { lida: true });
    return { atualizadas: r.affected ?? 0 };
  }

  static async xml(organizacaoId: string, id: string): Promise<{ nome: string; conteudo: string }> {
    const nota = await notas().findOne({ where: { id, organizacaoId } });
    if (!nota) throw AppError.notFound('Nota fiscal', id);
    if (!nota.xml) throw new AppError('Esta nota só chegou em resumo: o XML completo ainda não está disponível (depende da ciência da operação).', 409);
    return { nome: `NFe${nota.chave}.xml`, conteudo: nota.xml };
  }

  static async danfe(organizacaoId: string, id: string): Promise<{ nome: string; pdf: Buffer }> {
    const nota = await notas().findOne({ where: { id, organizacaoId } });
    if (!nota) throw AppError.notFound('Nota fiscal', id);
    if (!nota.xml) throw new AppError('Esta nota só chegou em resumo: o DANFE depende do XML completo.', 409);
    const doc = interpretarDocumento({ nsu: nota.nsu, schema: 'procNFe_v4.00.xsd', xml: nota.xml });
    if (doc.tipo !== 'NFE_COMPLETA') throw new AppError('Não consegui ler o XML desta nota.', 422);
    return { nome: `DANFE-${nota.chave}.pdf`, pdf: await gerarDanfeSimplificado(doc as NfeCompleta) };
  }

  static async fornecedores(organizacaoId: string) {
    const linhas = await notas()
      .createQueryBuilder('n')
      .select('n.emitente_cnpj', 'cnpj')
      .addSelect('MAX(n.emitente_nome)', 'nome')
      .addSelect('COUNT(*)::int', 'quantidade')
      .addSelect(`COALESCE(SUM(n.valor_total) FILTER (WHERE n.situacao = 'AUTORIZADA'), 0)::float`, 'valorTotal')
      .addSelect('MAX(n.data_emissao)', 'ultimaEmissao')
      .where('n.organizacao_id = :organizacaoId', { organizacaoId })
      .andWhere('n.emitente_cnpj IS NOT NULL')
      .groupBy('n.emitente_cnpj')
      .orderBy('"valorTotal"', 'DESC')
      .getRawMany<{ cnpj: string; nome: string; quantidade: number; valorTotal: number; ultimaEmissao: Date | null }>();
    return linhas;
  }

  static async emails(organizacaoId: string, situacao?: string) {
    const q = AppDataSource.getRepository(FiscalEmail)
      .createQueryBuilder('e')
      .innerJoinAndSelect('e.nota', 'n')
      .where('e.organizacao_id = :organizacaoId', { organizacaoId })
      .orderBy('e.criado_em', 'DESC')
      .limit(200);
    if (situacao) q.andWhere('e.situacao = :situacao', { situacao });
    const linhas = await q.getMany();
    return linhas.map((e) => ({ ...emailPublico(e), nota: { id: e.nota.id, numero: e.nota.numero, emitenteNome: e.nota.emitenteNome, valorTotal: e.nota.valorTotal, chave: e.nota.chave } }));
  }

  static consultas(organizacaoId: string, limite = 50) {
    return AppDataSource.getRepository(FiscalConsulta).find({ where: { organizacaoId }, order: { iniciadaEm: 'DESC' }, take: Math.min(limite, 200) });
  }

  // ------------------------------------------------------------------- painel

  static async painel(organizacaoId: string, agora = new Date()) {
    const config = await FiscalConfigService.obterOuCriar(organizacaoId);
    const cert = await FiscalConfigService.statusCertificado(organizacaoId);
    const hoje = inicioDoDia(agora);
    const semana = inicioDoDia(agora, 6);
    const mes = inicioDoMes(agora);

    const contar = async (desde: Date) => notas().createQueryBuilder('n').where('n.organizacao_id = :organizacaoId', { organizacaoId }).andWhere('n.criado_em >= :desde', { desde }).getCount();
    const totais = await notas()
      .createQueryBuilder('n')
      .select(`COUNT(*) FILTER (WHERE n.data_emissao >= :mes)::int`, 'notasMes')
      .addSelect(`COALESCE(SUM(n.valor_total) FILTER (WHERE n.data_emissao >= :mes AND n.situacao = 'AUTORIZADA'), 0)::float`, 'valorMes')
      .addSelect(`COUNT(*) FILTER (WHERE n.situacao = 'CANCELADA' AND n.cancelada_em >= :mes)::int`, 'canceladasMes')
      .addSelect(`COUNT(*) FILTER (WHERE n.tipo_documento = 'RESUMO' AND n.situacao = 'AUTORIZADA')::int`, 'semXml')
      .addSelect(`COUNT(*) FILTER (WHERE n.lida = false)::int`, 'naoLidas')
      .addSelect(`COUNT(*) FILTER (WHERE n.tipo_documento = 'COMPLETA')::int`, 'xmlArmazenados')
      .where('n.organizacao_id = :organizacaoId', { organizacaoId })
      .setParameters({ mes })
      .getRawOne<{ notasMes: number; valorMes: number; canceladasMes: number; semXml: number; naoLidas: number; xmlArmazenados: number }>();
    // Central de envios de XML: só os e-mails de XML (o aviso de resumo e o e-mail do Trier têm outro papel).
    const xml = await AppDataSource.getRepository(FiscalEmail)
      .createQueryBuilder('e')
      .select(`COUNT(*) FILTER (WHERE e.situacao IN ('PENDENTE','PROCESSANDO','REENVIO_SOLICITADO','FALHOU'))::int`, 'pendentes')
      .addSelect(`COUNT(*) FILTER (WHERE e.situacao = 'FALHOU')::int`, 'falhos')
      .addSelect(`COUNT(*) FILTER (WHERE e.situacao = 'ENVIADO' AND e.enviado_em >= :hoje)::int`, 'enviadosHoje')
      .where('e.organizacao_id = :organizacaoId', { organizacaoId })
      .andWhere(`e.tipo = 'XML'`)
      .setParameters({ hoje })
      .getRawOne<{ pendentes: number; falhos: number; enviadosHoje: number }>();
    const duplicados = await AppDataSource.getRepository(FiscalConsulta)
      .createQueryBuilder('c')
      .select(`COALESCE(SUM(c.duplicados) FILTER (WHERE c.iniciada_em >= :hoje), 0)::int`, 'hoje')
      .addSelect('COALESCE(SUM(c.duplicados), 0)::int', 'total')
      .where('c.organizacao_id = :organizacaoId', { organizacaoId })
      .setParameters({ hoje })
      .getRawOne<{ hoje: number; total: number }>();
    const ultimoEnvio = await AppDataSource.getRepository(FiscalEnvioLote)
      .createQueryBuilder('l')
      .select('MAX(l.concluido_em)', 'ultimo')
      .where('l.organizacao_id = :organizacaoId', { organizacaoId })
      .andWhere(`l.situacao = 'ENVIADO'`)
      .getRawOne<{ ultimo: Date | null }>();
    const emailsPorSituacao = await AppDataSource.getRepository(FiscalEmail)
      .createQueryBuilder('e')
      .select('e.situacao', 'situacao')
      .addSelect('COUNT(*)::int', 'quantidade')
      .where('e.organizacao_id = :organizacaoId', { organizacaoId })
      .groupBy('e.situacao')
      .getRawMany<{ situacao: string; quantidade: number }>();
    const email = (s: string) => emailsPorSituacao.find((x) => x.situacao === s)?.quantidade ?? 0;
    const ultimaConsulta = await AppDataSource.getRepository(FiscalConsulta).findOne({ where: { organizacaoId }, order: { iniciadaEm: 'DESC' } });

    // ----- semáforo + alertas
    const alertas: Array<{ nivel: Nivel; texto: string }> = [];
    let consulta: Nivel = 'verde';
    if (!cert.existe) {
      consulta = 'vermelho';
      alertas.push({ nivel: 'vermelho', texto: 'Nenhum certificado digital cadastrado. Sem ele não dá para consultar a SEFAZ.' });
    } else if (cert.situacao === 'VENCIDO' || cert.situacao === 'AINDA_NAO_VALIDO') {
      consulta = 'vermelho';
      alertas.push({ nivel: 'vermelho', texto: cert.situacao === 'VENCIDO' ? 'O certificado digital está vencido.' : 'O certificado digital ainda não está válido.' });
    } else if (cert.situacao === 'VENCE_EM_BREVE') {
      consulta = pior(consulta, 'amarelo');
      alertas.push({ nivel: 'amarelo', texto: `O certificado digital vence em ${cert.diasParaVencer} dia(s).` });
    }
    if (config.bloqueadoAte && config.bloqueadoAte > agora) {
      consulta = 'vermelho';
      alertas.push({ nivel: 'vermelho', texto: 'A SEFAZ bloqueou novas consultas por consumo indevido (cStat 656). O sistema aguarda o fim do bloqueio.' });
    }
    if (ultimaConsulta && !ultimaConsulta.sucesso) {
      consulta = pior(consulta, 'amarelo');
      alertas.push({ nivel: 'amarelo', texto: `A última consulta falhou: ${ultimaConsulta.erro ?? 'erro desconhecido'}` });
    }
    if (!config.consultaAtiva) {
      consulta = pior(consulta, 'amarelo');
      alertas.push({ nivel: 'amarelo', texto: 'A consulta automática está desligada.' });
    }
    if (config.ambiente === 2) alertas.push({ nivel: 'amarelo', texto: 'Ambiente de HOMOLOGAÇÃO: as notas reais de fornecedores só aparecem no ambiente de produção.' });
    let emails: Nivel = 'verde';
    if (email('FALHOU') > 0) {
      emails = 'vermelho';
      alertas.push({ nivel: 'vermelho', texto: `${email('FALHOU')} e-mail(s) falharam no envio.` });
    }
    if (!smtpConfigurado()) {
      emails = pior(emails, 'amarelo');
      alertas.push({ nivel: 'amarelo', texto: 'O envio de e-mails (SMTP) ainda não foi configurado no servidor.' });
    } else if (config.enviarEmail && config.emailsDestino.length === 0) {
      emails = pior(emails, 'amarelo');
      alertas.push({ nivel: 'amarelo', texto: 'Nenhum e-mail de destino cadastrado.' });
    }
    if ((totais?.semXml ?? 0) > 0) alertas.push({ nivel: 'amarelo', texto: `${totais!.semXml} nota(s) só chegaram em resumo (sem XML completo).` });

    return {
      geral: pior(consulta, emails),
      consulta,
      emails,
      alertas,
      ambiente: config.ambiente,
      consultaAtiva: config.consultaAtiva,
      emConsulta: FiscalDistribuicaoService.estaExecutando(organizacaoId),
      ultimaConsultaEm: config.ultimaConsultaEm,
      ultimoCstat: config.ultimoCstat,
      proximaConsultaEm: config.proximaConsultaEm,
      bloqueadoAte: config.bloqueadoAte,
      ultNsu: config.ultNsu,
      maxNsu: config.maxNsu,
      certificado: cert,
      recebidasHoje: await contar(hoje),
      recebidasSemana: await contar(semana),
      notasMes: totais?.notasMes ?? 0,
      valorMes: totais?.valorMes ?? 0,
      canceladasMes: totais?.canceladasMes ?? 0,
      semXml: totais?.semXml ?? 0,
      naoLidas: totais?.naoLidas ?? 0,
      emailsPendentes: email('PENDENTE') + email('REENVIO_SOLICITADO') + email('PROCESSANDO'),
      emailsEnviados: email('ENVIADO'),
      emailsFalhos: email('FALHOU'),
      // ---- Central de envios de XML
      modoEnvioXml: config.modoEnvioXml,
      horarioEnvioLote: config.horarioEnvioLote,
      proximoEnvioEm: FiscalEnvioXmlService.proximoEnvio(config, agora),
      ultimoEnvioEm: ultimoEnvio?.ultimo ?? null,
      xmlArmazenados: totais?.xmlArmazenados ?? 0,
      xmlPendentes: xml?.pendentes ?? 0,
      xmlEnviadosHoje: xml?.enviadosHoje ?? 0,
      xmlFalhos: xml?.falhos ?? 0,
      xmlDuplicadosHoje: duplicados?.hoje ?? 0,
      xmlDuplicadosTotal: duplicados?.total ?? 0,
    };
  }

  /** Para a página de diagnóstico: estado das peças, sem nenhum segredo. */
  static async diagnostico(organizacaoId: string) {
    const config = await FiscalConfigService.obterOuCriar(organizacaoId);
    const cert = await FiscalConfigService.statusCertificado(organizacaoId);
    return {
      ambiente: config.ambiente === 1 ? 'produção' : 'homologação',
      consultaAtiva: config.consultaAtiva,
      certificado: cert,
      smtp: { configurado: smtpConfigurado(), servidor: env.smtp.host ? 'definido' : null },
      appUrl: env.appUrl,
      fusoHorario: 'America/Recife',
      ultNsu: config.ultNsu,
      maxNsu: config.maxNsu,
      ultimoCstat: config.ultimoCstat,
      ultimoMotivo: config.ultimoMotivo,
      bloqueadoAte: config.bloqueadoAte,
      proximaConsultaEm: config.proximaConsultaEm,
      consultasRecentes: await this.consultas(organizacaoId, 30),
      chaveFiscalPropria: !!env.fiscalChave,
    };
  }
}

function emailPublico(e: FiscalEmail) {
  return {
    id: e.id,
    notaId: e.notaId,
    tipo: e.tipo,
    situacao: e.situacao,
    destinatarios: e.destinatarios,
    tentativas: e.tentativas,
    proximaTentativaEm: e.proximaTentativaEm,
    enviadoEm: e.enviadoEm,
    porLink: e.porLink,
    erro: e.erro,
    loteId: e.loteId,
    criadoEm: e.criadoEm,
  };
}

export type { FiscalConfiguracao };
