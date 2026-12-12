import { In, Not } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import { GerarEscalaDTO, TurnoDTO } from '../dtos/escala.dto';
import { Escala, EscalaAusencia, EscalaHistorico, EscalaTroca, EscalaTurno, EscalaVersao, StatusEscala } from '../models/Escala';
import { Usuario } from '../models/Usuario';
import { AppError } from '../utils/AppError';
import { analisarCapacidade } from '../utils/escalas/capacidade';
import { calcularCobertura } from '../utils/escalas/cobertura';
import { gerarEscala, turnoDeFolga } from '../utils/escalas/gerador';
import { comModeloForcado } from '../utils/escalas/modelos';
import { contarEspeciaisTrabalhados } from '../utils/escalas/restricoes';
import { calcularVeredito } from '../utils/escalas/veredito';
import { datasDoPeriodo, diferencaDias, somarDias } from '../utils/escalas/tempo';
import { ConfigEscala, Conflito, ModeloEscala, PerfilColaborador, Turno } from '../utils/escalas/tipos';
import { metricasDeCobertura } from '../utils/escalas/metricas';
import { minutosTrabalhados, resumoDeConflitos, validarEscala } from '../utils/escalas/validador';
import { AuditoriaService } from './AuditoriaService';
import { AutorEscala, EscalaCadastroService } from './EscalaCadastroService';
import type { DadosExportEscala } from './EscalaExportService';
import { EscalaNotificacaoService } from './EscalaNotificacaoService';

const repoEscala = () => AppDataSource.getRepository(Escala);
const repoTurno = () => AppDataSource.getRepository(EscalaTurno);
const repoHistorico = () => AppDataSource.getRepository(EscalaHistorico);
const repoVersao = () => AppDataSource.getRepository(EscalaVersao);
const repoTroca = () => AppDataSource.getRepository(EscalaTroca);
const repoUsuario = () => AppDataSource.getRepository(Usuario);
const repoAusencia = () => AppDataSource.getRepository(EscalaAusencia);

/** Marca, em `funcao`, os dias de ausência que vêm de um período cadastrado (são refeitos a cada geração). */
export const MARCA_AUSENCIA_PERIODO = 'PERIODO';
const ROTULO_AUSENCIA: Record<string, string> = { FERIAS: 'Férias', ATESTADO: 'Atestado', AFASTAMENTO: 'Afastado', OUTRO: 'Ausência' };

const fmtData = (d: string) => d.split('-').reverse().join('/');

export function turnoParaUtil(t: EscalaTurno): Turno {
  return {
    usuarioId: t.usuarioId,
    data: t.data,
    tipo: t.tipo,
    inicio: t.inicio,
    fim: t.fim,
    intervaloInicio: t.intervaloInicio,
    intervaloFim: t.intervaloFim,
    setor: t.setor,
    funcao: t.funcao,
    cobrindoUsuarioId: t.cobrindoUsuarioId,
    reforco: t.reforco,
    modeloNome: t.modeloNome,
    origem: t.origem,
    observacao: t.observacao,
  };
}

export function turnoDtoParaEntidade(organizacaoId: string, escalaId: string, t: Turno): Partial<EscalaTurno> {
  return { organizacaoId, escalaId, ...t };
}

/** O que o histórico guarda de um turno (sem ids de ligação). */
function resumoDoTurno(t: Turno | null) {
  if (!t) return undefined;
  return { tipo: t.tipo, inicio: t.inicio, fim: t.fim, intervaloInicio: t.intervaloInicio, intervaloFim: t.intervaloFim, setor: t.setor, funcao: t.funcao, observacao: t.observacao };
}

export class EscalaService {
  // ------------------------------------------------------------------ leitura

  static async listar(organizacaoId: string, filtros: { simulacao?: boolean; status?: StatusEscala } = {}) {
    const where: Record<string, unknown> = { organizacaoId };
    if (filtros.simulacao !== undefined) where.simulacao = filtros.simulacao;
    if (filtros.status) where.status = filtros.status;
    return repoEscala().find({ where, order: { dataInicio: 'DESC', criadoEm: 'DESC' } });
  }

  static async obter(organizacaoId: string, id: string): Promise<Escala> {
    const escala = await repoEscala().findOne({ where: { id, organizacaoId } });
    if (!escala) throw AppError.notFound('Escala', id);
    return escala;
  }

  static async turnosDe(escalaId: string): Promise<Turno[]> {
    const linhas = await repoTurno().find({ where: { escalaId }, order: { data: 'ASC' } });
    return linhas.map(turnoParaUtil);
  }

  /** Quem aparece na escala: quem tem turno nela (mesmo que tenha sido desativado depois). */
  private static async colaboradoresDa(organizacaoId: string, turnos: Turno[], modeloForcado: Escala['modeloForcado'] = null) {
    const cfg = await EscalaCadastroService.obterConfig(organizacaoId);
    const perfis = comModeloForcado(await EscalaCadastroService.carregarPerfis(organizacaoId, false), modeloForcado, cfg.cargaCincoDoisMin);
    const ids = new Set(turnos.map((t) => t.usuarioId));
    const usados = perfis.filter((p) => ids.has(p.usuarioId));
    const usuarios = await repoUsuario().find({ where: { organizacaoId, id: In(usados.map((p) => p.usuarioId)) } });
    const icone = new Map(usuarios.map((u) => [u.id, u.icone]));
    return {
      perfis: usados,
      resumo: usados.map((p) => ({ usuarioId: p.usuarioId, nome: p.nome, icone: icone.get(p.usuarioId) ?? '🙂', cargo: p.cargo, setorPrincipal: p.setorPrincipal, funcoes: EscalaCadastroService.funcoesDe(p), substitutoImediato: !!p.substitutoImediato, modelo: p.modelo, cargaSemanalMin: p.cargaSemanalMin, ativo: p.ativo })),
    };
  }

  static validar(escala: Pick<Escala, 'dataInicio' | 'dataFim'>, turnos: Turno[], perfis: PerfilColaborador[], config: ConfigEscala): Conflito[] {
    return validarEscala({ inicio: escala.dataInicio, fim: escala.dataFim, turnos, perfis, config });
  }

  static coberturaDoPeriodo(escala: Pick<Escala, 'dataInicio' | 'dataFim'>, turnos: Turno[], config: ConfigEscala) {
    const porData = new Map<string, Turno[]>();
    for (const t of turnos) porData.set(t.data, [...(porData.get(t.data) ?? []), t]);
    return datasDoPeriodo(escala.dataInicio, escala.dataFim).map((d) => calcularCobertura(porData.get(d) ?? [], config, d));
  }

  /** A escala completa para a tela do gerente: turnos, quem participa, conflitos e o mapa de cobertura. */
  static async detalhe(organizacaoId: string, id: string) {
    const escala = await this.obter(organizacaoId, id);
    const [turnos, config] = await Promise.all([this.turnosDe(id), EscalaCadastroService.obterConfig(organizacaoId)]);
    const { perfis, resumo } = await this.colaboradoresDa(organizacaoId, turnos, escala.modeloForcado);
    const conflitos = this.validar(escala, turnos, perfis, config);
    return { escala, turnos, colaboradores: resumo, conflitos, resumoConflitos: resumoDeConflitos(conflitos), veredito: calcularVeredito(conflitos), cobertura: this.coberturaDoPeriodo(escala, turnos, config), config };
  }

  // ------------------------------------------------------------------- gerar

  /** Folgas/ausências já aprovadas para o período viram lançamentos fixos: o gerador não mexe nelas. */
  private static async fixosAprovados(organizacaoId: string, inicio: string, fim: string, usuarios: Set<string>): Promise<Turno[]> {
    const trocas = await repoTroca().find({ where: { organizacaoId, status: 'APROVADA', tipo: In(['FOLGA', 'AUSENCIA']) } });
    return trocas
      .filter((t) => t.dataOrigem >= inicio && t.dataOrigem <= fim && usuarios.has(t.solicitanteId))
      .map((t) => ({ ...turnoDeFolga(t.solicitanteId, t.dataOrigem, t.tipo === 'AUSENCIA' ? 'Ausência aprovada' : 'Folga aprovada'), tipo: t.tipo === 'AUSENCIA' ? ('AUSENCIA' as const) : ('FOLGA' as const), origem: 'TROCA' as const }));
  }

  /** Períodos de férias/atestado/afastamento cadastrados: cada dia vira uma ausência fixa que o gerador respeita. */
  private static async fixosDeAusencias(organizacaoId: string, inicio: string, fim: string, usuarios: Set<string>): Promise<Turno[]> {
    const periodos = await repoAusencia().find({ where: { organizacaoId } });
    const dias = new Map<string, Turno>();
    for (const a of periodos) {
      if (!usuarios.has(a.usuarioId) || a.dataFim < inicio || a.dataInicio > fim) continue;
      for (const data of datasDoPeriodo(a.dataInicio > inicio ? a.dataInicio : inicio, a.dataFim < fim ? a.dataFim : fim)) {
        dias.set(`${a.usuarioId}|${data}`, { ...turnoDeFolga(a.usuarioId, data, ROTULO_AUSENCIA[a.tipo] ?? 'Ausência'), tipo: 'AUSENCIA', funcao: MARCA_AUSENCIA_PERIODO, origem: 'TROCA' });
      }
    }
    return [...dias.values()];
  }

  /** Os últimos dias da escala oficial anterior, para o descanso e a sequência de dias não "recomeçarem" na virada. */
  private static async diasAnteriores(organizacaoId: string, inicio: string): Promise<Turno[]> {
    const de = somarDias(inicio, -7);
    const ate = somarDias(inicio, -1);
    const linhas = await repoTurno()
      .createQueryBuilder('t')
      .innerJoin(Escala, 'e', 'e.id = t.escala_id')
      .where('t.organizacao_id = :organizacaoId', { organizacaoId })
      .andWhere('e.simulacao = false')
      .andWhere("e.status IN ('PUBLICADA', 'APROVADA')")
      .andWhere('t.data BETWEEN :de AND :ate', { de, ate })
      .orderBy('t.data', 'ASC')
      .getMany();
    const porChave = new Map<string, Turno>();
    for (const t of linhas) porChave.set(`${t.usuarioId}|${t.data}`, turnoParaUtil(t));
    return [...porChave.values()];
  }

  /**
   * Quantos domingos e feriados cada pessoa trabalhou nos últimos dias (janela configurável, 90 por padrão) em escalas
   * publicadas ou aprovadas. É a memória do rodízio: o gerador usa para dar a folga a quem mais trabalhou nesses dias,
   * em vez de recomeçar a distribuição do zero a cada mês. Simulações não contam.
   */
  static async historicoEspeciais(organizacaoId: string, inicio: string, config: ConfigEscala, ids?: Set<string>): Promise<Record<string, number>> {
    const janela = config.rodizioJanelaDias ?? 90;
    const linhas = await repoTurno()
      .createQueryBuilder('t')
      .innerJoin(Escala, 'e', 'e.id = t.escala_id')
      .where('t.organizacao_id = :organizacaoId', { organizacaoId })
      .andWhere("t.tipo = 'TRABALHO'")
      .andWhere('e.simulacao = false')
      .andWhere("e.status IN ('PUBLICADA', 'APROVADA')")
      .andWhere('t.data BETWEEN :de AND :ate', { de: somarDias(inicio, -janela), ate: somarDias(inicio, -1) })
      .getMany();
    // a mesma pessoa/dia pode aparecer em duas escalas sobrepostas: conta uma vez
    const unicos = new Map<string, { usuarioId: string; data: string }>();
    for (const t of linhas) if (!ids || ids.has(t.usuarioId)) unicos.set(`${t.usuarioId}|${t.data}`, { usuarioId: t.usuarioId, data: t.data });
    return contarEspeciaisTrabalhados([...unicos.values()]);
  }

  /** Dias antes da admissão viram ausência fixa (como férias): a pessoa só entra na escala a partir de quando foi admitida. */
  private static comAdmissao(perfis: PerfilColaborador[], inicio: string, fim: string, fixos: Turno[]): Turno[] {
    const usados = new Set(fixos.map((t) => `${t.usuarioId}|${t.data}`));
    const extras: Turno[] = [];
    for (const p of perfis) {
      if (!p.dataAdmissao || p.dataAdmissao <= inicio) continue;
      const ultimo = somarDias(p.dataAdmissao, -1);
      for (const data of datasDoPeriodo(inicio, ultimo < fim ? ultimo : fim)) {
        if (usados.has(`${p.usuarioId}|${data}`)) continue;
        extras.push({ ...turnoDeFolga(p.usuarioId, data, 'Antes da admissão'), tipo: 'AUSENCIA', funcao: MARCA_AUSENCIA_PERIODO, origem: 'TROCA' });
      }
    }
    return [...fixos, ...extras];
  }

  /** Fixos do período: ausências cadastradas (mandam em tudo), edições manuais, depois folgas/ausências aprovadas em pedidos. */
  private static async fixosDoPeriodo(organizacaoId: string, inicio: string, fim: string, ids: Set<string>, manuais: Turno[]): Promise<Turno[]> {
    const ausencias = await this.fixosDeAusencias(organizacaoId, inicio, fim, ids);
    const chave = (t: Turno) => `${t.usuarioId}|${t.data}`;
    const usadas = new Set(ausencias.map(chave));
    const manuaisLivres = manuais.filter((t) => !usadas.has(chave(t)));
    manuaisLivres.forEach((t) => usadas.add(chave(t)));
    const aprovados = (await this.fixosAprovados(organizacaoId, inicio, fim, ids)).filter((t) => !usadas.has(chave(t)));
    return [...ausencias, ...manuaisLivres, ...aprovados];
  }

  /** "A equipe dá conta?": compara o que a loja exige com o que a equipe entrega no período, antes de gerar. */
  static async capacidade(organizacaoId: string, inicio: string, fim: string, modelo?: ModeloEscala) {
    const config = await EscalaCadastroService.obterConfig(organizacaoId);
    const perfis = comModeloForcado(await EscalaCadastroService.carregarPerfis(organizacaoId), modelo, config.cargaCincoDoisMin);
    const ausencias = (await repoAusencia().find({ where: { organizacaoId } })).filter((a) => a.dataFim >= inicio && a.dataInicio <= fim);
    return analisarCapacidade({ inicio, fim, perfis, config, ausencias });
  }

  static async gerar(organizacaoId: string, dto: GerarEscalaDTO, autor: AutorEscala) {
    const config = await EscalaCadastroService.obterConfig(organizacaoId);
    let perfis = await EscalaCadastroService.carregarPerfis(organizacaoId);
    if (dto.usuarioIds && dto.usuarioIds.length > 0) {
      if (!dto.simulacao) throw new AppError('Escolher quem entra só é permitido em simulações.', 400);
      perfis = perfis.filter((p) => dto.usuarioIds!.includes(p.usuarioId));
    }
    if (perfis.length === 0) {
      throw new AppError('Cadastre pelo menos um colaborador ativo na escala antes de gerar.', 400);
    }
    perfis = comModeloForcado(perfis, dto.modelo, config.cargaCincoDoisMin);
    const modelos = await EscalaCadastroService.carregarModelos(organizacaoId);
    const ids = new Set(perfis.map((p) => p.usuarioId));
    const fixos = this.comAdmissao(perfis, dto.dataInicio, dto.dataFim, dto.simulacao ? [] : await this.fixosDoPeriodo(organizacaoId, dto.dataInicio, dto.dataFim, ids, []));
    const anteriores = (await this.diasAnteriores(organizacaoId, dto.dataInicio)).filter((t) => ids.has(t.usuarioId));
    const historicoEspeciais = await this.historicoEspeciais(organizacaoId, dto.dataInicio, config, ids);
    const turnos = gerarEscala({ inicio: dto.dataInicio, fim: dto.dataFim, perfis, modelos, config, fixos, anteriores, historicoEspeciais });

    const nome = dto.nome ?? `${dto.simulacao ? 'Simulação' : 'Escala'} ${fmtData(dto.dataInicio).slice(0, 5)} a ${fmtData(dto.dataFim).slice(0, 5)}`;
    const escala = await AppDataSource.transaction(async (m) => {
      const criada = await m.getRepository(Escala).save(
        m.getRepository(Escala).create({ organizacaoId, nome, tipo: dto.tipo, dataInicio: dto.dataInicio, dataFim: dto.dataFim, status: 'RASCUNHO', versao: 1, simulacao: dto.simulacao, modeloForcado: dto.modelo ?? null, criadoPorNome: autor.nome }),
      );
      for (let i = 0; i < turnos.length; i += 400) {
        await m.getRepository(EscalaTurno).insert(turnos.slice(i, i + 400).map((t) => turnoDtoParaEntidade(organizacaoId, criada.id, t)) as EscalaTurno[]);
      }
      await m.getRepository(EscalaHistorico).insert({ organizacaoId, escalaId: criada.id, versao: 1, acao: 'escala.gerada', depois: { pessoas: perfis.length, dias: datasDoPeriodo(dto.dataInicio, dto.dataFim).length, modelo: dto.modelo ?? 'cadastro de cada um' }, autorNome: autor.nome });
      return criada;
    });
    await AuditoriaService.registrar(organizacaoId, autor, dto.simulacao ? 'escala.simulacao_gerada' : 'escala.gerada', `${nome} (${fmtData(dto.dataInicio)} a ${fmtData(dto.dataFim)}).`);
    return this.detalhe(organizacaoId, escala.id);
  }

  /** Gera de novo uma escala em rascunho — mantendo (ou não) o que foi editado à mão. */
  static async regerar(organizacaoId: string, id: string, opcoes: { preservarManuais: boolean; motivo?: string }, autor: AutorEscala) {
    const escala = await this.obter(organizacaoId, id);
    if (escala.status === 'PUBLICADA' || escala.status === 'ARQUIVADA') {
      throw AppError.conflict('Só dá para gerar de novo uma escala em rascunho ou aprovada. Duplique a escala publicada para criar uma nova versão.');
    }
    const config = await EscalaCadastroService.obterConfig(organizacaoId);
    const atuais = await this.turnosDe(id);
    const perfis = comModeloForcado(await EscalaCadastroService.carregarPerfis(organizacaoId), escala.modeloForcado, config.cargaCincoDoisMin);
    const ids = new Set(perfis.map((p) => p.usuarioId));
    const modelos = await EscalaCadastroService.carregarModelos(organizacaoId);
    // dias de ausência de período são refeitos a partir do cadastro de ausências (podem ter sido removidos ou mudado)
    const manuais = opcoes.preservarManuais ? atuais.filter((t) => t.origem !== 'AUTO' && ids.has(t.usuarioId) && t.funcao !== MARCA_AUSENCIA_PERIODO) : [];
    const fixos = this.comAdmissao(perfis, escala.dataInicio, escala.dataFim, escala.simulacao ? manuais : await this.fixosDoPeriodo(organizacaoId, escala.dataInicio, escala.dataFim, ids, manuais));
    const anteriores = (await this.diasAnteriores(organizacaoId, escala.dataInicio)).filter((t) => ids.has(t.usuarioId));
    const historicoEspeciais = await this.historicoEspeciais(organizacaoId, escala.dataInicio, config, ids);
    const turnos = gerarEscala({ inicio: escala.dataInicio, fim: escala.dataFim, perfis, modelos, config, fixos, anteriores, historicoEspeciais });

    await AppDataSource.transaction(async (m) => {
      await m.getRepository(EscalaTurno).delete({ escalaId: id });
      for (let i = 0; i < turnos.length; i += 400) {
        await m.getRepository(EscalaTurno).insert(turnos.slice(i, i + 400).map((t) => turnoDtoParaEntidade(organizacaoId, id, t)) as EscalaTurno[]);
      }
      await m.getRepository(Escala).update({ id }, { status: 'RASCUNHO', aprovadaEm: null, aprovadaPorNome: null });
      await m.getRepository(EscalaHistorico).insert({ organizacaoId, escalaId: id, versao: escala.versao, acao: 'escala.regerada', depois: { preservouManuais: opcoes.preservarManuais, mantidos: manuais.length }, motivo: opcoes.motivo ?? null, autorNome: autor.nome });
    });
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.regerada', `${escala.nome}: gerada de novo (${manuais.length} edição(ões) manual(is) mantida(s)).`);
    return this.detalhe(organizacaoId, id);
  }

  // ------------------------------------------------------------ edição manual

  static async salvarTurno(organizacaoId: string, escalaId: string, dto: TurnoDTO, autor: AutorEscala) {
    const escala = await this.obter(organizacaoId, escalaId);
    if (escala.status === 'ARQUIVADA') throw AppError.conflict('Escala arquivada não pode ser editada.');
    if (dto.data < escala.dataInicio || dto.data > escala.dataFim) throw new AppError('A data está fora do período da escala.', 400);
    const perfis = await EscalaCadastroService.carregarPerfis(organizacaoId, false);
    const alvo = perfis.find((p) => p.usuarioId === dto.usuarioId);
    if (!alvo) throw new AppError('Essa pessoa não está cadastrada na escala.', 400);

    const existente = await repoTurno().findOne({ where: { escalaId, usuarioId: dto.usuarioId, data: dto.data } });
    const antes = existente ? turnoParaUtil(existente) : null;
    const depois: Turno = {
      usuarioId: dto.usuarioId,
      data: dto.data,
      tipo: dto.tipo,
      inicio: dto.tipo === 'TRABALHO' ? dto.inicio ?? null : null,
      fim: dto.tipo === 'TRABALHO' ? dto.fim ?? null : null,
      intervaloInicio: dto.tipo === 'TRABALHO' ? dto.intervaloInicio ?? null : null,
      intervaloFim: dto.tipo === 'TRABALHO' ? dto.intervaloFim ?? null : null,
      setor: dto.tipo === 'TRABALHO' ? dto.setor ?? null : null,
      funcao: dto.tipo === 'TRABALHO' ? dto.funcao ?? null : null,
      cobrindoUsuarioId: dto.tipo === 'TRABALHO' ? dto.cobrindoUsuarioId ?? null : null,
      reforco: dto.tipo === 'TRABALHO' && dto.funcao === 'REFORCO',
      modeloNome: null,
      origem: 'MANUAL',
      observacao: dto.observacao ?? null,
    };
    if ((dto.intervaloInicio && !dto.intervaloFim) || (!dto.intervaloInicio && dto.intervaloFim)) {
      throw new AppError('Informe o início e o fim do intervalo, ou nenhum dos dois.', 400);
    }
    if (dto.cobrindoUsuarioId && !perfis.some((p) => p.usuarioId === dto.cobrindoUsuarioId)) throw new AppError('A pessoa coberta não está na escala.', 400);

    if (existente) await repoTurno().update({ id: existente.id }, depois as Partial<EscalaTurno>);
    else await repoTurno().insert(turnoDtoParaEntidade(organizacaoId, escalaId, depois) as EscalaTurno);

    await repoHistorico().insert({
      organizacaoId,
      escalaId,
      versao: escala.versao,
      acao: 'turno.editado',
      usuarioAlvoId: dto.usuarioId,
      data: dto.data,
      antes: resumoDoTurno(antes),
      depois: resumoDoTurno(depois),
      motivo: dto.motivo ?? null,
      autorNome: autor.nome,
    });
    if (escala.status === 'APROVADA') await repoEscala().update({ id: escalaId }, { status: 'RASCUNHO', aprovadaEm: null, aprovadaPorNome: null });
    if (escala.status === 'PUBLICADA' && !escala.simulacao) {
      await EscalaNotificacaoService.notificar(organizacaoId, [dto.usuarioId], 'turno_alterado', `Sua escala de ${fmtData(dto.data).slice(0, 5)} foi alterada`, dto.motivo ?? null);
    }
    return this.detalhe(organizacaoId, escalaId);
  }

  // ------------------------------------------------------------------- fluxo

  static async aprovar(organizacaoId: string, id: string, autor: AutorEscala) {
    const escala = await this.obter(organizacaoId, id);
    if (escala.simulacao) throw AppError.conflict('Simulação não pode ser aprovada. Use "Usar como escala oficial" para criar um rascunho a partir dela.');
    if (escala.status !== 'RASCUNHO') throw AppError.conflict('Só uma escala em rascunho pode ser aprovada.');
    await repoEscala().update({ id }, { status: 'APROVADA', aprovadaEm: new Date(), aprovadaPorNome: autor.nome });
    await repoHistorico().insert({ organizacaoId, escalaId: id, versao: escala.versao, acao: 'escala.aprovada', autorNome: autor.nome });
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.aprovada', escala.nome);
    return this.detalhe(organizacaoId, id);
  }

  static async publicar(organizacaoId: string, id: string, opcoes: { confirmarConflitos: boolean; motivo?: string }, autor: AutorEscala) {
    const escala = await this.obter(organizacaoId, id);
    if (escala.simulacao) throw AppError.conflict('Simulação não pode ser publicada.');
    if (escala.status === 'PUBLICADA') throw AppError.conflict('Essa escala já está publicada.');
    if (escala.status === 'ARQUIVADA') throw AppError.conflict('Escala arquivada não pode ser publicada.');

    const [turnos, config] = await Promise.all([this.turnosDe(id), EscalaCadastroService.obterConfig(organizacaoId)]);
    const { perfis } = await this.colaboradoresDa(organizacaoId, turnos, escala.modeloForcado);
    const conflitos = this.validar(escala, turnos, perfis, config);
    const resumo = resumoDeConflitos(conflitos);
    const veredito = calcularVeredito(conflitos);
    if (resumo.erros > 0 && !opcoes.confirmarConflitos) {
      throw new AppError(`A escala tem ${resumo.erros} conflito(s) grave(s). Revise ou confirme a publicação mesmo assim.`, 409, {
        codigo: 'CONFLITOS_NA_PUBLICACAO',
        resumo,
        veredito,
        conflitos: conflitos.filter((c) => c.gravidade === 'ERRO').slice(0, 40),
      });
    }

    // Publicar com conflito crítico é uma decisão do administrador e precisa ficar explicada no histórico.
    if (resumo.erros > 0 && (opcoes.motivo ?? '').trim().length < 10) {
      throw new AppError('Para publicar com conflitos críticos, escreva a justificativa (no mínimo 10 caracteres).', 422, { codigo: 'JUSTIFICATIVA_OBRIGATORIA', resumo, veredito });
    }

    // Duas escalas oficiais no mesmo período deixariam o colaborador sem saber qual vale: a anterior é arquivada.
    const sobrepostas = (await repoEscala().find({ where: { organizacaoId, simulacao: false, status: 'PUBLICADA', id: Not(id) } })).filter((e) => e.dataInicio <= escala.dataFim && e.dataFim >= escala.dataInicio);
    const novaVersao = escala.publicadaEm ? escala.versao + 1 : escala.versao;
    const agora = new Date();
    await AppDataSource.transaction(async (m) => {
      for (const antiga of sobrepostas) {
        await m.getRepository(Escala).update({ id: antiga.id }, { status: 'ARQUIVADA' });
        await m.getRepository(EscalaHistorico).insert({ organizacaoId, escalaId: antiga.id, versao: antiga.versao, acao: 'escala.substituida', motivo: `Substituída por "${escala.nome}".`, autorNome: autor.nome });
      }
      await m.getRepository(Escala).update(
        { id },
        {
          status: 'PUBLICADA',
          versao: novaVersao,
          publicadaEm: agora,
          publicadaPorNome: autor.nome,
          publicadaComConflitos: resumo.erros > 0,
          aprovadaEm: escala.aprovadaEm ?? agora,
          aprovadaPorNome: escala.aprovadaPorNome ?? autor.nome,
        },
      );
      await m.getRepository(EscalaVersao).save(m.getRepository(EscalaVersao).create({ organizacaoId, escalaId: id, versao: novaVersao, motivo: opcoes.motivo ?? null, autorNome: autor.nome, turnos, conflitos: conflitos.filter((c) => c.gravidade !== 'INFO').slice(0, 200) }));
      await m.getRepository(EscalaHistorico).insert({
        organizacaoId,
        escalaId: id,
        versao: novaVersao,
        acao: 'escala.publicada',
        depois: { resumoConflitos: resumo, confirmouConflitos: resumo.erros > 0, veredito: veredito.status },
        motivo: opcoes.motivo ?? null,
        autorNome: autor.nome,
      });
    });
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.publicada', `${escala.nome} v${novaVersao}${resumo.erros > 0 ? ` — publicada com ${resumo.erros} conflito(s) confirmado(s)` : ''}.`);
    await EscalaNotificacaoService.notificar(organizacaoId, [...new Set(turnos.filter((t) => t.tipo !== 'AUSENCIA').map((t) => t.usuarioId))], 'escala_publicada', `Nova escala: ${fmtData(escala.dataInicio).slice(0, 5)} a ${fmtData(escala.dataFim).slice(0, 5)}`, 'Confira os seus dias em "Minha escala".');
    return this.detalhe(organizacaoId, id);
  }

  static async arquivar(organizacaoId: string, id: string, autor: AutorEscala) {
    const escala = await this.obter(organizacaoId, id);
    if (escala.status === 'ARQUIVADA') return this.detalhe(organizacaoId, id);
    await repoEscala().update({ id }, { status: 'ARQUIVADA' });
    await repoHistorico().insert({ organizacaoId, escalaId: id, versao: escala.versao, acao: 'escala.arquivada', autorNome: autor.nome });
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.arquivada', escala.nome);
    return this.detalhe(organizacaoId, id);
  }

  /** Muda só o nome da escala (o desenho dos turnos fica como está). */
  static async renomear(organizacaoId: string, id: string, nome: string, autor: AutorEscala) {
    const escala = await this.obter(organizacaoId, id);
    if (escala.nome === nome) return escala;
    await repoEscala().update({ id, organizacaoId }, { nome });
    await repoHistorico().insert({ organizacaoId, escalaId: id, versao: escala.versao, acao: 'escala.renomeada', antes: { nome: escala.nome }, depois: { nome }, autorNome: autor.nome });
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.renomeada', `${escala.nome} → ${nome}`);
    return { ...escala, nome };
  }

  static async excluir(organizacaoId: string, id: string, autor: AutorEscala) {
    const escala = await this.obter(organizacaoId, id);
    if (escala.status === 'PUBLICADA') throw AppError.conflict('Arquive a escala publicada antes de excluir.');
    await repoEscala().delete({ id, organizacaoId });
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.excluida', escala.nome);
  }

  /**
   * Copia uma escala (oficial ou simulação) para um novo período, como rascunho oficial. Se o novo período
   * for mais longo, o desenho se repete; se for mais curto, é cortado.
   */
  static async duplicar(organizacaoId: string, id: string, opcoes: { nome?: string; dataInicio: string; dataFim?: string; simulacao?: boolean }, autor: AutorEscala) {
    const origem = await this.obter(organizacaoId, id);
    const turnosOrigem = await this.turnosDe(id);
    const tamanho = diferencaDias(origem.dataInicio, origem.dataFim) + 1;
    const fim = opcoes.dataFim ?? somarDias(opcoes.dataInicio, tamanho - 1);
    if (fim < opcoes.dataInicio) throw new AppError('A data final não pode ser antes da inicial.', 400);
    if (diferencaDias(opcoes.dataInicio, fim) >= 62) throw new AppError('O período pode ter no máximo 62 dias.', 400);
    const datasNovas = datasDoPeriodo(opcoes.dataInicio, fim);
    const porDia = new Map<string, Turno[]>();
    for (const t of turnosOrigem) porDia.set(t.data, [...(porDia.get(t.data) ?? []), t]);
    const turnos: Turno[] = [];
    datasNovas.forEach((novaData, i) => {
      const dataOrigem = somarDias(origem.dataInicio, i % tamanho);
      for (const t of porDia.get(dataOrigem) ?? []) turnos.push({ ...t, data: novaData, origem: t.origem === 'TROCA' ? 'MANUAL' : t.origem });
    });
    const simulacao = opcoes.simulacao ?? false;
    const nome = opcoes.nome ?? `${origem.nome} (${simulacao ? 'simulação' : 'cópia'} ${fmtData(opcoes.dataInicio).slice(0, 5)})`;
    const nova = await AppDataSource.transaction(async (m) => {
      const criada = await m.getRepository(Escala).save(m.getRepository(Escala).create({ organizacaoId, nome, tipo: origem.tipo, dataInicio: opcoes.dataInicio, dataFim: fim, status: 'RASCUNHO', versao: 1, simulacao, modeloForcado: origem.modeloForcado, criadoPorNome: autor.nome }));
      for (let i = 0; i < turnos.length; i += 400) {
        await m.getRepository(EscalaTurno).insert(turnos.slice(i, i + 400).map((t) => turnoDtoParaEntidade(organizacaoId, criada.id, t)) as EscalaTurno[]);
      }
      await m.getRepository(EscalaHistorico).insert({ organizacaoId, escalaId: criada.id, versao: 1, acao: 'escala.duplicada', depois: { origemId: id, origemNome: origem.nome }, autorNome: autor.nome });
      return criada;
    });
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.duplicada', `${origem.nome} → ${nome}.`);
    return this.detalhe(organizacaoId, nova.id);
  }

  // ---------------------------------------------------------------- histórico

  static async historico(organizacaoId: string, id: string) {
    await this.obter(organizacaoId, id);
    const linhas = await repoHistorico().find({ where: { escalaId: id, organizacaoId }, order: { criadoEm: 'DESC' }, take: 300 });
    const alvos = [...new Set(linhas.map((l) => l.usuarioAlvoId).filter((v): v is string => !!v))];
    const usuarios = alvos.length > 0 ? await repoUsuario().find({ where: { organizacaoId, id: In(alvos) } }) : [];
    const nomes = new Map(usuarios.map((u) => [u.id, u.nome]));
    return linhas.map((l) => ({ ...l, usuarioAlvoNome: l.usuarioAlvoId ? nomes.get(l.usuarioAlvoId) ?? null : null }));
  }

  static async versoes(organizacaoId: string, id: string) {
    await this.obter(organizacaoId, id);
    const linhas = await repoVersao().find({ where: { escalaId: id, organizacaoId }, order: { versao: 'DESC' } });
    return linhas.map((v) => ({ id: v.id, versao: v.versao, motivo: v.motivo, autorNome: v.autorNome, criadoEm: v.criadoEm, turnos: Array.isArray(v.turnos) ? v.turnos.length : 0, conflitos: v.conflitos?.length ?? 0 }));
  }

  // ------------------------------------------------- exportação e simulador

  static async paraExportar(organizacaoId: string, id: string): Promise<DadosExportEscala> {
    const d = await this.detalhe(organizacaoId, id);
    return { escala: d.escala, pessoas: d.colaboradores.map((c) => ({ usuarioId: c.usuarioId, nome: c.nome, cargo: c.cargo })), turnos: d.turnos, conflitos: d.conflitos, cobertura: d.cobertura };
  }

  /** Números de uma escala para comparar cenários (a oficial contra simulações, ou duas simulações). */
  static async indicadores(organizacaoId: string, id: string) {
    const d = await this.detalhe(organizacaoId, id);
    const datas = datasDoPeriodo(d.escala.dataInicio, d.escala.dataFim);
    const cobertura = metricasDeCobertura(d.turnos, d.config, datas);
    const porPessoa = new Map<string, number>();
    for (const t of d.turnos) porPessoa.set(t.usuarioId, (porPessoa.get(t.usuarioId) ?? 0) + minutosTrabalhados(t));
    const totalMin = [...porPessoa.values()].reduce((a, b) => a + b, 0);
    const soma = (campo: 'horasEmFalta' | 'horasSemNinguem' | 'pessoaHorasFaltando' | 'horasNoMinimo' | 'horasDeReforco' | 'horasComExcesso') => Object.values(cobertura.porSetor).reduce((acc, s) => acc + s[campo], 0);
    return {
      escala: { id: d.escala.id, nome: d.escala.nome, simulacao: d.escala.simulacao, status: d.escala.status, dataInicio: d.escala.dataInicio, dataFim: d.escala.dataFim },
      pessoas: d.colaboradores.length,
      horasTrabalhadas: Math.round(totalMin / 6) / 10,
      conflitos: d.resumoConflitos,
      veredito: d.veredito,
      horasEmFalta: soma('horasEmFalta'),
      horasSemNinguem: soma('horasSemNinguem'),
      pessoaHorasFaltando: soma('pessoaHorasFaltando'),
      horasNoMinimo: soma('horasNoMinimo'),
      horasDeReforco: soma('horasDeReforco'),
      horasComExcesso: soma('horasComExcesso'),
      porSetor: cobertura.porSetor,
    };
  }
}
