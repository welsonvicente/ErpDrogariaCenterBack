import { EntityManager } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import { logger } from '../config/logger';
import { FiscalConfiguracao, FiscalConsulta, FiscalEmail, FiscalEvento, FiscalNota, OrigemConsulta, SituacaoNota } from '../models/Fiscal';
import { AppError } from '../utils/AppError';
import { EVENTOS_CANCELAMENTO, EVENTOS_MANIFESTACAO, EventoNfe, interpretarDocumento, NfeCompleta, ResumoNfe } from '../utils/fiscal/nfe';
import { consultarDistribuicao, ErroSefaz, normalizarNsu, TransporteSefaz } from '../utils/fiscal/sefaz';
import { FiscalConfigService } from './FiscalConfigService';
import { FiscalEmailService } from './FiscalEmailService';
import { FiscalManifestacaoService, NIVEL_MANIFESTACAO } from './FiscalManifestacaoService';

/** Quantas chamadas seguidas uma execução faz quando a SEFAZ diz que ainda há documentos (ultNSU < maxNSU). */
export const MAX_CHAMADAS_POR_EXECUCAO = 10;
/**
 * Pausa entre uma chamada e a seguinte DENTRO da mesma execução (a SEFAZ pune rajadas). Zero nos testes.
 * Depois que uma execução bate no teto de chamadas com documentos ainda pendentes, só volta a consultar depois do
 * intervalo normal (≥ 60 min): antes disso o agendador (a cada 5 min) repetia a rajada e a SEFAZ respondia cStat 656.
 */
export const PAUSA_ENTRE_CHAMADAS_MS = process.env.NODE_ENV === 'test' ? 0 : 3000;
/** Esperas obrigatórias da SEFAZ. */
export const MINUTOS_ESPERA_SEM_DOCUMENTOS = 60;
export const MINUTOS_BLOQUEIO_CONSUMO_INDEVIDO = 61;
/** Falha de rede/SEFAZ fora do ar: tenta de novo mais tarde, sem martelar. */
export const MINUTOS_ESPERA_FALHA_TRANSITORIA = 30;

const DESCRICAO_EVENTO: Record<string, string> = {
  '110111': 'Cancelamento',
  '110112': 'Cancelamento por substituição',
  '210200': 'Confirmação da operação',
  '210210': 'Ciência da operação',
  '210220': 'Desconhecimento da operação',
  '210240': 'Operação não realizada',
};

const mais = (de: Date, minutos: number) => new Date(de.getTime() + minutos * 60_000);
const menorOuIgual = (a: string, b: string) => a <= b; // NSU tem 15 dígitos com zeros à esquerda: comparação de texto vale

export interface ResultadoExecucao {
  consultaId: string;
  sucesso: boolean;
  cstat: number | null;
  motivo: string | null;
  chamadas: number;
  documentos: number;
  notasNovas: number;
  eventos: number;
  cancelamentos: number;
  /** Documentos que a SEFAZ entregou de novo (nota já guardada): não foram cadastrados nem enviados outra vez. */
  duplicados: number;
  ultNsu: string;
  maxNsu: string;
  proximaConsultaEm: Date | null;
  erro: string | null;
}

interface ContagemLote {
  documentos: number;
  notasNovas: number;
  eventos: number;
  cancelamentos: number;
  duplicados: number;
}

export class FiscalDistribuicaoService {
  /** Os testes trocam por uma SEFAZ de mentira; em produção fica vazio (HTTPS com certificado de cliente). */
  static transporte: TransporteSefaz | undefined;
  private static emExecucao = new Set<string>();
  /** Os testes zeram; em produção é PAUSA_ENTRE_CHAMADAS_MS. */
  static pausaEntreChamadasMs = PAUSA_ENTRE_CHAMADAS_MS;

  static estaExecutando(organizacaoId: string) {
    return this.emExecucao.has(organizacaoId);
  }

  /**
   * Uma consulta (que pode juntar várias chamadas seguidas enquanto a SEFAZ disser que há mais documentos).
   * Respeita as esperas da SEFAZ: nunca consulta antes de `proximaConsultaEm` nem durante o bloqueio por consumo indevido.
   */
  static async executar(organizacaoId: string, origem: OrigemConsulta, agora = new Date()): Promise<ResultadoExecucao> {
    if (this.emExecucao.has(organizacaoId)) throw new AppError('Já existe uma consulta à SEFAZ em andamento.', 409);
    this.emExecucao.add(organizacaoId);
    try {
      return await this.executarSemTrava(organizacaoId, origem, agora);
    } finally {
      this.emExecucao.delete(organizacaoId);
    }
  }

  private static async executarSemTrava(organizacaoId: string, origem: OrigemConsulta, agora: Date): Promise<ResultadoExecucao> {
    const config = await FiscalConfigService.obterOuCriar(organizacaoId);
    if (config.bloqueadoAte && config.bloqueadoAte > agora) {
      throw new AppError(`A SEFAZ bloqueou novas consultas por consumo indevido. Só será possível consultar de novo após ${formatarHora(config.bloqueadoAte)}.`, 409);
    }
    if (config.proximaConsultaEm && config.proximaConsultaEm > agora) {
      throw new AppError(`Para não sobrecarregar a SEFAZ, a próxima consulta só pode ser feita após ${formatarHora(config.proximaConsultaEm)}.`, 409);
    }
    const material = await FiscalConfigService.carregarMaterial(organizacaoId);

    const consultas = AppDataSource.getRepository(FiscalConsulta);
    const consulta = await consultas.save(
      consultas.create({ organizacaoId, origem, ambiente: config.ambiente, iniciadaEm: agora, nsuInicial: config.ultNsu, nsuFinal: config.ultNsu }),
    );
    const total: ContagemLote = { documentos: 0, notasNovas: 0, eventos: 0, cancelamentos: 0, duplicados: 0 };
    let proxima: Date | null = null;

    try {
      for (let chamada = 0; chamada < MAX_CHAMADAS_POR_EXECUCAO; chamada++) {
        if (chamada > 0 && this.pausaEntreChamadasMs > 0) await new Promise((resolve) => setTimeout(resolve, this.pausaEntreChamadasMs));
        const retorno = await consultarDistribuicao(
          { ambiente: config.ambiente, cUFAutor: config.ufAutor, cnpj: config.cnpj, ultNSU: config.ultNsu },
          material,
          { transporte: this.transporte },
        );
        consulta.chamadas += 1;
        consulta.cstat = retorno.cStat;
        consulta.motivo = retorno.motivo;
        consulta.maxNsu = retorno.maxNSU;
        config.ultimoCstat = retorno.cStat;
        config.ultimoMotivo = retorno.motivo;
        config.maxNsu = retorno.maxNSU;

        if (retorno.cStat === 656) {
          // Consumo indevido: a SEFAZ manda parar. Guardamos o ultNSU que ela devolve e esperamos o bloqueio passar.
          if (menorOuIgual(config.ultNsu, retorno.ultNSU)) config.ultNsu = retorno.ultNSU;
          config.bloqueadoAte = mais(agora, MINUTOS_BLOQUEIO_CONSUMO_INDEVIDO);
          proxima = config.bloqueadoAte;
          consulta.sucesso = false;
          consulta.erro = `A SEFAZ bloqueou novas consultas (cStat 656: ${retorno.motivo}).`;
          break;
        }

        if (retorno.cStat === 137) {
          // Nenhum documento novo: esperar pelo menos 1 hora.
          if (menorOuIgual(config.ultNsu, retorno.ultNSU)) config.ultNsu = retorno.ultNSU;
          proxima = mais(agora, Math.max(MINUTOS_ESPERA_SEM_DOCUMENTOS, config.intervaloMinutos));
          break;
        }

        if (retorno.cStat === 138) {
          // Grava os documentos e SÓ ENTÃO avança o NSU: se algo falhar, o mesmo lote é pedido de novo (e é idempotente).
          const contagem = await this.gravarLote(config, retorno.documentos);
          total.documentos += contagem.documentos;
          total.notasNovas += contagem.notasNovas;
          total.eventos += contagem.eventos;
          total.cancelamentos += contagem.cancelamentos;
          total.duplicados += contagem.duplicados;
          config.ultNsu = retorno.ultNSU;
          consulta.nsuFinal = config.ultNsu;
          if (retorno.ultNSU >= retorno.maxNSU) {
            proxima = mais(agora, config.intervaloMinutos);
            break;
          }
          // ainda há documentos: segue na próxima volta (a SEFAZ permite quando ultNSU < maxNSU)
          proxima = null;
          continue;
        }

        // Qualquer outro código (serviço paralisado, rejeição...): não insistir.
        consulta.sucesso = false;
        consulta.erro = `A SEFAZ respondeu cStat ${retorno.cStat}: ${retorno.motivo}`;
        proxima = mais(agora, Math.max(MINUTOS_ESPERA_SEM_DOCUMENTOS, config.intervaloMinutos));
        break;
      }
      // Bateu no teto de chamadas e ainda há documentos: esperar o intervalo normal antes de voltar (nunca rajadas seguidas).
      if (proxima === null && consulta.sucesso) proxima = mais(agora, Math.max(MINUTOS_ESPERA_SEM_DOCUMENTOS, config.intervaloMinutos));
    } catch (erro) {
      consulta.sucesso = false;
      consulta.erro = erro instanceof Error ? erro.message : 'Falha desconhecida na consulta.';
      proxima = erro instanceof ErroSefaz && !erro.transitorio ? mais(agora, MINUTOS_ESPERA_SEM_DOCUMENTOS) : mais(agora, MINUTOS_ESPERA_FALHA_TRANSITORIA);
      config.ultimoMotivo = consulta.erro.slice(0, 500);
      logger.error('Monitor Fiscal: falha ao consultar a SEFAZ', { organizacaoId, mensagem: consulta.erro });
    }

    consulta.documentos = total.documentos;
    consulta.notasNovas = total.notasNovas;
    consulta.eventos = total.eventos;
    consulta.cancelamentos = total.cancelamentos;
    consulta.duplicados = total.duplicados;
    consulta.nsuFinal = config.ultNsu;
    consulta.terminouEm = new Date();
    config.ultimaConsultaEm = agora;
    config.proximaConsultaEm = proxima;
    // Recarrega só os campos que esta execução mexe (a tela pode ter alterado outros enquanto isto rodava).
    await AppDataSource.getRepository(FiscalConfiguracao).update(
      { id: config.id },
      {
        ultNsu: config.ultNsu,
        maxNsu: config.maxNsu,
        proximaConsultaEm: config.proximaConsultaEm,
        bloqueadoAte: config.bloqueadoAte,
        ultimaConsultaEm: config.ultimaConsultaEm,
        ultimoCstat: config.ultimoCstat,
        ultimoMotivo: config.ultimoMotivo,
      },
    );
    await consultas.save(consulta);

    // Ciência automática (opcional, só da ciência): depois de gravar as notas. Se falhar, a consulta já está salva.
    if (config.cienciaAutomatica && consulta.sucesso) {
      await FiscalManifestacaoService.cienciaAutomatica(organizacaoId, agora).catch((erro) =>
        logger.warn('Monitor Fiscal: ciência automática não executada', { organizacaoId, mensagem: erro instanceof Error ? erro.message : 'erro' }),
      );
    }

    logger.info('Monitor Fiscal: consulta concluída', { organizacaoId, origem, cstat: consulta.cstat, documentos: total.documentos, sucesso: consulta.sucesso });
    return {
      consultaId: consulta.id,
      sucesso: consulta.sucesso,
      cstat: consulta.cstat,
      motivo: consulta.motivo,
      chamadas: consulta.chamadas,
      documentos: total.documentos,
      notasNovas: total.notasNovas,
      eventos: total.eventos,
      cancelamentos: total.cancelamentos,
      duplicados: total.duplicados,
      ultNsu: config.ultNsu,
      maxNsu: config.maxNsu,
      proximaConsultaEm: config.proximaConsultaEm,
      erro: consulta.erro,
    };
  }

  /** Chamado pelo agendador: organizações com a consulta ligada e a hora de consultar já chegada. */
  static async executarAgendadas(agora = new Date()): Promise<void> {
    const candidatas = await AppDataSource.getRepository(FiscalConfiguracao).find({ where: { consultaAtiva: true } });
    for (const config of candidatas) {
      if (config.bloqueadoAte && config.bloqueadoAte > agora) continue;
      if (config.proximaConsultaEm && config.proximaConsultaEm > agora) continue;
      if (this.emExecucao.has(config.organizacaoId)) continue;
      try {
        await this.executar(config.organizacaoId, 'AGENDADA', agora);
      } catch (erro) {
        // certificado ausente/vencido etc.: registra e segue para a próxima organização
        const mensagem = erro instanceof Error ? erro.message : 'erro';
        logger.warn('Monitor Fiscal: consulta agendada não executada', { organizacaoId: config.organizacaoId, mensagem });
        await AppDataSource.getRepository(FiscalConfiguracao).update({ id: config.id }, { ultimoMotivo: mensagem.slice(0, 500), proximaConsultaEm: mais(agora, MINUTOS_ESPERA_SEM_DOCUMENTOS) });
      }
    }
  }

  // ------------------------------------------------------------ gravação do lote

  private static gravarLote(config: FiscalConfiguracao, documentos: Array<{ nsu: string; schema: string; xml: string }>): Promise<ContagemLote> {
    return AppDataSource.transaction(async (manager) => {
      const contagem: ContagemLote = { documentos: 0, notasNovas: 0, eventos: 0, cancelamentos: 0, duplicados: 0 };
      for (const bruto of documentos) {
        const doc = interpretarDocumento(bruto);
        contagem.documentos += 1;
        if (doc.tipo === 'RESUMO_NFE') {
          const r = await this.gravarResumo(manager, config, doc);
          if (r === 'NOVA') contagem.notasNovas += 1;
          else contagem.duplicados += 1;
        } else if (doc.tipo === 'NFE_COMPLETA') {
          const r = await this.gravarCompleta(manager, config, doc);
          if (r === 'NOVA') contagem.notasNovas += 1;
          else if (r === 'DUPLICADA') contagem.duplicados += 1;
        } else if (doc.tipo === 'EVENTO') {
          const r = await this.gravarEvento(manager, config.organizacaoId, doc);
          if (r.novo) contagem.eventos += 1;
          if (r.cancelou) contagem.cancelamentos += 1;
        } else {
          logger.warn('Monitor Fiscal: documento não reconhecido ignorado', { schema: doc.schema, nsu: doc.nsu });
        }
      }
      return contagem;
    });
  }

  /** O cancelamento pode ter chegado ANTES da nota (NSUs fora de ordem): então a nota já nasce cancelada. */
  private static async cancelamentoRegistrado(manager: EntityManager, organizacaoId: string, chave: string): Promise<Date | null> {
    const evento = await manager.getRepository(FiscalEvento).findOne({ where: EVENTOS_CANCELAMENTO.map((tipoEvento) => ({ organizacaoId, chave, tipoEvento })) });
    return evento ? (evento.dataEvento ?? evento.criadoEm) : null;
  }

  /** @returns 'NOVA' se a nota é nova; 'DUPLICADA' se a SEFAZ entregou de novo um resumo de nota que já estava guardada. */
  private static async gravarResumo(manager: EntityManager, config: FiscalConfiguracao, doc: ResumoNfe): Promise<'NOVA' | 'DUPLICADA'> {
    const repo = manager.getRepository(FiscalNota);
    const existente = await repo.findOne({ where: { organizacaoId: config.organizacaoId, chave: doc.chave } });
    if (existente) {
      // Resumo nunca sobrescreve a nota completa; só pode avisar que foi cancelada/denegada.
      if (doc.situacao !== 'AUTORIZADA' && existente.situacao === 'AUTORIZADA') {
        existente.situacao = doc.situacao;
        if (doc.situacao === 'CANCELADA') existente.canceladaEm = existente.canceladaEm ?? new Date();
        await repo.save(existente);
      }
      return 'DUPLICADA';
    }
    const cancelamento = await this.cancelamentoRegistrado(manager, config.organizacaoId, doc.chave);
    const situacao: SituacaoNota = cancelamento ? 'CANCELADA' : doc.situacao;
    const nota = await repo.save(
      repo.create({
        organizacaoId: config.organizacaoId,
        chave: doc.chave,
        nsu: doc.nsu,
        tipoDocumento: 'RESUMO',
        situacao,
        emitenteCnpj: doc.emitenteCnpj,
        emitenteNome: doc.emitenteNome?.slice(0, 200) ?? null,
        numero: numeroDaChave(doc.chave),
        serie: serieDaChave(doc.chave),
        dataEmissao: doc.dataEmissao,
        dataAutorizacao: doc.dataAutorizacao,
        valorTotal: doc.valorTotal,
        protocolo: doc.protocolo,
        canceladaEm: situacao === 'CANCELADA' ? (cancelamento ?? new Date()) : null,
      }),
    );
    if (situacao !== 'CANCELADA') await FiscalEmailService.enfileirar(manager, config, nota, 'AVISO');
    return 'NOVA';
  }

  /**
   * @returns 'NOVA' se a nota é nova; 'COMPLETADA' se só tínhamos o resumo e agora temos o XML (entra na fila de e-mail, não conta
   * como nota nova no painel); 'DUPLICADA' se a SEFAZ entregou de novo um XML já guardado (nada é cadastrado nem enviado outra vez).
   */
  private static async gravarCompleta(manager: EntityManager, config: FiscalConfiguracao, doc: NfeCompleta): Promise<'NOVA' | 'COMPLETADA' | 'DUPLICADA'> {
    const repo = manager.getRepository(FiscalNota);
    const existente = await repo.findOne({ where: { organizacaoId: config.organizacaoId, chave: doc.chave } });
    if (existente?.tipoDocumento === 'COMPLETA') return 'DUPLICADA'; // reentrega do mesmo documento

    const cancelamento = await this.cancelamentoRegistrado(manager, config.organizacaoId, doc.chave);
    const situacao: SituacaoNota = cancelamento || existente?.situacao === 'CANCELADA' ? 'CANCELADA' : doc.situacao;
    const campos = {
      nsu: doc.nsu,
      tipoDocumento: 'COMPLETA' as const,
      situacao,
      emitenteCnpj: doc.emitenteCnpj,
      emitenteNome: doc.emitenteNome?.slice(0, 200) ?? null,
      numero: doc.numero,
      serie: doc.serie,
      dataEmissao: doc.dataEmissao,
      dataAutorizacao: doc.dataAutorizacao,
      valorTotal: doc.valorTotal,
      protocolo: doc.protocolo,
      xml: doc.xml,
      itens: doc.itens,
      canceladaEm: situacao === 'CANCELADA' ? (existente?.canceladaEm ?? cancelamento ?? new Date()) : null,
    };
    const nota = existente ? await repo.save(Object.assign(existente, campos)) : await repo.save(repo.create({ organizacaoId: config.organizacaoId, chave: doc.chave, ...campos }));
    if (situacao !== 'CANCELADA') {
      await FiscalEmailService.enfileirar(manager, config, nota, 'XML');
      await FiscalEmailService.enfileirarTrier(manager, config, nota);
    }
    return existente ? 'COMPLETADA' : 'NOVA';
  }

  private static async gravarEvento(manager: EntityManager, organizacaoId: string, doc: EventoNfe): Promise<{ novo: boolean; cancelou: boolean }> {
    const eventos = manager.getRepository(FiscalEvento);
    const ja = await eventos.findOne({ where: { organizacaoId, chave: doc.chave, tipoEvento: doc.tipoEvento, sequencia: doc.sequencia } });
    // Um resumo de evento não pode apagar o evento completo já guardado.
    if (ja && (!ja.xml || doc.resumido)) return { novo: false, cancelou: false };
    if (ja) {
      ja.xml = doc.xml;
      ja.protocolo = doc.protocolo ?? ja.protocolo;
      await eventos.save(ja);
      return { novo: false, cancelou: false };
    }
    await eventos.save(
      eventos.create({
        organizacaoId,
        chave: doc.chave,
        tipoEvento: doc.tipoEvento,
        sequencia: doc.sequencia,
        descricao: (doc.descricao || DESCRICAO_EVENTO[doc.tipoEvento] || `Evento ${doc.tipoEvento}`).slice(0, 200),
        protocolo: doc.protocolo,
        dataEvento: doc.dataEvento,
        nsu: doc.nsu,
        xml: doc.xml,
      }),
    );

    const notas = manager.getRepository(FiscalNota);
    const nota = await notas.findOne({ where: { organizacaoId, chave: doc.chave } });
    let cancelou = false;
    if (nota) {
      if (EVENTOS_CANCELAMENTO.includes(doc.tipoEvento)) {
        if (nota.situacao !== 'CANCELADA') cancelou = true;
        nota.situacao = 'CANCELADA';
        nota.canceladaEm = nota.canceladaEm ?? doc.dataEvento ?? new Date();
        await notas.save(nota);
      } else if (EVENTOS_MANIFESTACAO[doc.tipoEvento]) {
        // só sobe na escada: um evento antigo (NSU fora de ordem) não desfaz uma decisão final
        const nova = EVENTOS_MANIFESTACAO[doc.tipoEvento];
        if (NIVEL_MANIFESTACAO[nova] >= NIVEL_MANIFESTACAO[nota.manifestacao]) {
          nota.manifestacao = nova;
          await notas.save(nota);
        }
      }
    } else if (EVENTOS_CANCELAMENTO.includes(doc.tipoEvento)) {
      cancelou = true; // a nota ainda não chegou; ela nascerá cancelada (ver cancelamentoRegistrado)
    }
    return { novo: true, cancelou };
  }

  /** Para telas/testes: e-mails que a gravação enfileirou. */
  static emailsDaNota(organizacaoId: string, notaId: string) {
    return AppDataSource.getRepository(FiscalEmail).find({ where: { organizacaoId, notaId } });
  }
}

function formatarHora(data: Date) {
  return data.toLocaleString('pt-BR', { timeZone: 'America/Recife', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}

/** A chave de 44 dígitos traz série (pos. 22–24) e número (25–33): serve para exibir o resumo, que não os traz. */
function serieDaChave(chave: string) {
  return String(Number(chave.slice(22, 25)));
}
function numeroDaChave(chave: string) {
  return String(Number(chave.slice(25, 34)));
}

export { normalizarNsu };
