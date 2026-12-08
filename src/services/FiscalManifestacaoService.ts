import { AppDataSource } from '../config/data-source';
import { logger } from '../config/logger';
import { FiscalConfiguracao, FiscalManifestacao, FiscalNota, SituacaoManifestacao, TipoManifestacaoNota } from '../models/Fiscal';
import { AppError } from '../utils/AppError';
import {
  ACAO_RECEPCAO_EVENTO,
  CSTAT_EVENTO_DUPLICADO,
  CSTAT_EVENTO_REGISTRADO,
  DADOS_MANIFESTACAO,
  EntradaEvento,
  JUSTIFICATIVA_MAX,
  JUSTIFICATIVA_MIN,
  lerRetornoEventos,
  limparJustificativa,
  MAX_EVENTOS_POR_LOTE,
  montarEnvelopeEventos,
  RetornoEvento,
  URL_RECEPCAO_EVENTO,
} from '../utils/fiscal/evento';
import { ErroSefaz, TransporteSefaz, transporteHttps } from '../utils/fiscal/sefaz';
import { AuditoriaService } from './AuditoriaService';
import { AutorFiscal, FiscalConfigService } from './FiscalConfigService';
import { inicioDasRotinasAutomaticas } from './FiscalEmailService';

/** Quantas notas a ciência automática manifesta por rodada (cada rodada = no máx. 5 chamadas de 20 eventos). */
export const MAX_CIENCIA_AUTOMATICA_POR_RODADA = 100;
/** Depois de uma tentativa automática sem sucesso na mesma nota, só tenta de novo depois disto. */
export const HORAS_ENTRE_TENTATIVAS_AUTOMATICAS = 6;

/** Posição na "escada" da manifestação: a ciência pode ser seguida de uma decisão final, e a decisão final não muda mais. */
export const NIVEL_MANIFESTACAO: Record<SituacaoManifestacao, number> = { SEM_MANIFESTACAO: 0, CIENCIA: 1, CONFIRMACAO: 2, DESCONHECIMENTO: 2, NAO_REALIZADA: 2 };

export interface ItemManifestacao {
  nota: FiscalNota;
  tipo: TipoManifestacaoNota;
  justificativa: string | null;
  origem: 'MANUAL' | 'AUTOMATICA';
  usuarioNome: string | null;
}

export interface ResultadoEnvio {
  notaId: string;
  tipo: TipoManifestacaoNota;
  situacao: FiscalManifestacao['situacao'];
  cstat: number | null;
  motivo: string | null;
  protocolo: string | null;
}

const repoManifestacoes = () => AppDataSource.getRepository(FiscalManifestacao);
const repoNotas = () => AppDataSource.getRepository(FiscalNota);

export class FiscalManifestacaoService {
  /** Os testes trocam por uma SEFAZ de mentira; em produção fica vazio (HTTPS com certificado de cliente). */
  static transporte: TransporteSefaz | undefined;
  private static emEnvio = new Set<string>();

  static historico(organizacaoId: string, chave: string) {
    return repoManifestacoes().find({
      where: { organizacaoId, chave },
      order: { enviadoEm: 'DESC' },
      select: ['id', 'tipo', 'tipoEvento', 'origem', 'situacao', 'cstat', 'motivo', 'protocolo', 'justificativa', 'ambiente', 'usuarioNome', 'enviadoEm'],
    });
  }

  // -------------------------------------------------------------- manual

  /** Manifestação pedida por uma pessoa (ciência, confirmação, desconhecimento ou operação não realizada). */
  static async manifestar(organizacaoId: string, notaId: string, tipo: TipoManifestacaoNota, justificativa: string | null | undefined, autor: AutorFiscal): Promise<ResultadoEnvio> {
    const chaveTrava = `${organizacaoId}:${notaId}`;
    if (this.emEnvio.has(chaveTrava)) throw new AppError('Já existe uma manifestação sendo enviada para esta nota. Aguarde um instante.', 409);
    this.emEnvio.add(chaveTrava);
    try {
      const nota = await repoNotas().findOne({ where: { id: notaId, organizacaoId } });
      if (!nota) throw AppError.notFound('Nota fiscal', notaId);
      const texto = tipo === 'NAO_REALIZADA' ? limparJustificativa(justificativa) : null;
      this.validar(nota, tipo, texto);

      const config = await FiscalConfigService.obterOuCriar(organizacaoId);
      const [resultado] = await this.enviar(organizacaoId, config, [{ nota, tipo, justificativa: texto, origem: 'MANUAL', usuarioNome: autor.nome }]);
      await AuditoriaService.registrar(
        organizacaoId,
        autor,
        'fiscal.manifestacao',
        `Monitor Fiscal: ${DADOS_MANIFESTACAO[tipo].rotulo} da NF-e ${nota.numero ?? ''} (${nota.chave}) — ${resultado.situacao === 'REGISTRADA' ? `registrada (protocolo ${resultado.protocolo ?? '—'})` : `não registrada: ${resultado.motivo ?? 'sem detalhes'}`}.`,
      );
      if (resultado.situacao === 'FALHOU') throw new AppError(`Não foi possível enviar para a SEFAZ: ${resultado.motivo ?? 'falha de comunicação'}. Tente de novo em alguns minutos.`, 502);
      if (resultado.situacao === 'REJEITADA') {
        throw new AppError(`A SEFAZ não registrou a manifestação (cStat ${resultado.cstat ?? '?'}): ${resultado.motivo ?? 'sem detalhes'}`, 422);
      }
      return resultado;
    } finally {
      this.emEnvio.delete(chaveTrava);
    }
  }

  /** Regras que valem antes de qualquer envio (a SEFAZ ainda pode recusar por outras). */
  static validar(nota: FiscalNota, tipo: TipoManifestacaoNota, justificativa: string | null) {
    if (nota.situacao !== 'AUTORIZADA') throw new AppError(`Esta nota está ${nota.situacao === 'CANCELADA' ? 'cancelada' : 'denegada'}: não há o que manifestar.`, 409);
    const atual = NIVEL_MANIFESTACAO[nota.manifestacao];
    if (atual >= 2) throw new AppError('Esta nota já tem uma decisão final registrada (confirmação, desconhecimento ou operação não realizada). A SEFAZ não aceita outra.', 409);
    if (tipo === 'CIENCIA' && atual >= 1) throw new AppError('A ciência da operação já foi registrada para esta nota.', 409);
    if (tipo === 'NAO_REALIZADA') {
      const n = (justificativa ?? '').length;
      if (n < JUSTIFICATIVA_MIN || n > JUSTIFICATIVA_MAX) throw new AppError(`Explique o motivo da operação não realizada (de ${JUSTIFICATIVA_MIN} a ${JUSTIFICATIVA_MAX} caracteres).`, 422);
    }
  }

  // ------------------------------------------------------- ciência automática

  /**
   * Ciência da operação das notas que ainda estão só em resumo. Chamada depois de cada consulta, só quando a gestão
   * ligou a opção. NUNCA envia confirmação, desconhecimento ou "não realizada". Falha aqui não derruba a consulta.
   */
  static async cienciaAutomatica(organizacaoId: string, agora = new Date()): Promise<{ enviadas: number; registradas: number; falhas: number }> {
    const config = await FiscalConfigService.obterOuCriar(organizacaoId);
    const total = { enviadas: 0, registradas: 0, falhas: 0 };
    if (!config.cienciaAutomatica) return total;
    const limite = new Date(agora.getTime() - HORAS_ENTRE_TENTATIVAS_AUTOMATICAS * 3_600_000);
    const desde = inicioDasRotinasAutomaticas(config);
    const consulta = repoNotas()
      .createQueryBuilder('n')
      .where('n.organizacao_id = :organizacaoId', { organizacaoId })
      .andWhere(`n.situacao = 'AUTORIZADA' AND n.manifestacao = 'SEM_MANIFESTACAO' AND n.tipo_documento = 'RESUMO'`)
      .andWhere(
        `NOT EXISTS (SELECT 1 FROM fiscal_manifestacoes m WHERE m.organizacao_id = n.organizacao_id AND m.chave = n.chave AND m.tipo = 'CIENCIA' AND (m.situacao = 'REGISTRADA' OR (m.origem = 'AUTOMATICA' AND m.enviado_em > :limite)))`,
        { limite },
      )
      .orderBy('n.data_emissao', 'DESC', 'NULLS LAST')
      .limit(MAX_CIENCIA_AUTOMATICA_POR_RODADA);
    // Trava de data: notas emitidas antes não entram na ciência automática (continuam disponíveis para a ciência manual).
    if (desde) consulta.andWhere('n.data_emissao >= :desde', { desde });
    const candidatas = await consulta.getMany();
    if (candidatas.length === 0) return total;

    for (let i = 0; i < candidatas.length; i += MAX_EVENTOS_POR_LOTE) {
      const lote = candidatas.slice(i, i + MAX_EVENTOS_POR_LOTE);
      const resultados = await this.enviar(
        organizacaoId,
        config,
        lote.map((nota) => ({ nota, tipo: 'CIENCIA' as const, justificativa: null, origem: 'AUTOMATICA' as const, usuarioNome: null })),
        agora,
      );
      for (const r of resultados) {
        total.enviadas += 1;
        if (r.situacao === 'REGISTRADA') total.registradas += 1;
        else total.falhas += 1;
      }
      // Falha de comunicação: não insiste nos lotes seguintes (a próxima rodada tenta de novo).
      if (resultados.every((r) => r.situacao === 'FALHOU')) break;
    }
    logger.info('Monitor Fiscal: ciência automática', { organizacaoId, ...total });
    return total;
  }

  // ------------------------------------------------------------------ envio

  /** Envia um lote (até 20 eventos), guarda o histórico e atualiza as notas. Nunca lança por rejeição: devolve o resultado de cada uma. */
  static async enviar(organizacaoId: string, config: FiscalConfiguracao, itens: ItemManifestacao[], agora = new Date()): Promise<ResultadoEnvio[]> {
    const material = await FiscalConfigService.carregarMaterial(organizacaoId);
    const entradas: EntradaEvento[] = itens.map((i) => ({ chave: i.nota.chave, tipo: i.tipo, cnpj: config.cnpj, ambiente: config.ambiente, justificativa: i.justificativa, agora }));

    let retorno: ReturnType<typeof lerRetornoEventos> | null = null;
    let corpoResposta: string | null = null;
    let eventosXml: string[] = [];
    let falha: string | null = null;
    try {
      const envelope = montarEnvelopeEventos(entradas, material, agora.getTime());
      eventosXml = envelope.eventosXml;
      const transporte = this.transporte ?? transporteHttps;
      const resposta = await transporte({ url: URL_RECEPCAO_EVENTO[config.ambiente], corpo: envelope.corpo, certPem: material.certPem, keyPem: material.keyPem, timeoutMs: 60_000, acao: ACAO_RECEPCAO_EVENTO });
      corpoResposta = resposta.corpo;
      if (resposta.status === 401 || resposta.status === 403) throw new ErroSefaz(`A SEFAZ recusou o certificado (HTTP ${resposta.status}). Confira se o certificado A1 está válido e é do CNPJ configurado.`, false, resposta.status);
      if (resposta.status >= 400) throw new ErroSefaz(`A SEFAZ respondeu HTTP ${resposta.status}.`, resposta.status >= 500, resposta.status);
      retorno = lerRetornoEventos(resposta.corpo);
    } catch (erro) {
      falha = erro instanceof ErroSefaz ? erro.message : erro instanceof Error ? `Não foi possível falar com a SEFAZ (${erro.message}).` : 'Falha desconhecida ao enviar.';
      logger.warn('Monitor Fiscal: falha ao enviar manifestação', { organizacaoId, mensagem: falha });
    }

    const resultados: ResultadoEnvio[] = [];
    for (let i = 0; i < itens.length; i++) {
      const item = itens[i];
      const dados = DADOS_MANIFESTACAO[item.tipo];
      let situacao: FiscalManifestacao['situacao'] = 'FALHOU';
      let cstat: number | null = null;
      let motivo: string | null = falha;
      let protocolo: string | null = null;

      if (retorno) {
        const dele: RetornoEvento | undefined = retorno.eventos.find((r) => r.chave === item.nota.chave && r.tpEvento === dados.tpEvento) ?? (retorno.eventos.length === itens.length ? retorno.eventos[i] : undefined);
        if (retorno.cStat !== 128 || !dele) {
          // lote recusado como um todo (schema, certificado, ambiente...) ou sem retorno para esta nota
          situacao = 'REJEITADA';
          cstat = retorno.cStat;
          motivo = retorno.motivo || 'A SEFAZ não devolveu o resultado deste evento.';
        } else {
          cstat = dele.cStat;
          motivo = dele.motivo;
          protocolo = dele.protocolo;
          situacao = CSTAT_EVENTO_REGISTRADO.includes(dele.cStat) ? 'REGISTRADA' : 'REJEITADA';
        }
      }

      const duplicado = cstat === CSTAT_EVENTO_DUPLICADO;
      if (situacao === 'REGISTRADA' || duplicado) await this.aplicarNaNota(item.nota, item.tipo);

      await repoManifestacoes().save(
        repoManifestacoes().create({
          organizacaoId,
          notaId: item.nota.id,
          chave: item.nota.chave,
          tipo: item.tipo,
          tipoEvento: dados.tpEvento,
          sequencia: 1,
          origem: item.origem,
          situacao,
          cstat,
          motivo: motivo?.slice(0, 500) ?? null,
          protocolo,
          justificativa: item.justificativa,
          ambiente: config.ambiente,
          usuarioNome: item.usuarioNome,
          enviadoEm: agora,
          xmlEnviado: eventosXml[i] ?? null,
          xmlRetorno: corpoResposta,
        }),
      );
      resultados.push({ notaId: item.nota.id, tipo: item.tipo, situacao, cstat, motivo, protocolo });
    }
    return resultados;
  }

  /** Só sobe na "escada": uma ciência atrasada nunca desfaz uma decisão final. */
  private static async aplicarNaNota(nota: FiscalNota, tipo: TipoManifestacaoNota) {
    const atual = await repoNotas().findOne({ where: { id: nota.id } });
    if (!atual) return;
    if (NIVEL_MANIFESTACAO[tipo] >= NIVEL_MANIFESTACAO[atual.manifestacao]) {
      atual.manifestacao = tipo;
      await repoNotas().save(atual);
    }
    nota.manifestacao = atual.manifestacao;
  }
}
