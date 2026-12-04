import { In } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import { TrocaDTO } from '../dtos/escala.dto';
import { Escala, EscalaColaborador, EscalaHistorico, EscalaTroca, EscalaTurno, StatusTroca } from '../models/Escala';
import { PerfilUsuario, Usuario } from '../models/Usuario';
import { AppError } from '../utils/AppError';
import { comModeloForcado } from '../utils/escalas/modelos';
import { ConfigEscala, Conflito, PerfilColaborador, Turno } from '../utils/escalas/tipos';
import { aplicarPedido, comMudancas, MudancaDeTurno, PedidoDeTroca } from '../utils/escalas/trocas';
import { validarEscala } from '../utils/escalas/validador';
import { AuditoriaService } from './AuditoriaService';
import { AutorEscala, EscalaCadastroService } from './EscalaCadastroService';
import { EscalaNotificacaoService } from './EscalaNotificacaoService';
import { turnoParaUtil } from './EscalaService';

const repoTroca = () => AppDataSource.getRepository(EscalaTroca);
const repoTurno = () => AppDataSource.getRepository(EscalaTurno);
const repoEscala = () => AppDataSource.getRepository(Escala);
const repoUsuario = () => AppDataSource.getRepository(Usuario);

const ROTULO_TIPO: Record<string, string> = {
  HORARIO: 'troca de horário',
  TURNO: 'troca de turno',
  DIA: 'troca de dia',
  FOLGA: 'pedido de folga',
  SUBSTITUICAO: 'substituição',
  AUSENCIA: 'ausência',
};
const fmt = (d: string) => d.split('-').reverse().slice(0, 2).join('/');
const FINAIS: StatusTroca[] = ['APROVADA', 'RECUSADA', 'CANCELADA'];

const chaveConflito = (c: Conflito) => `${c.tipo}|${c.data ?? ''}|${c.usuarioId ?? ''}|${c.setor ?? ''}|${c.deHora ?? ''}`;

interface ContextoEscala {
  escala: Escala;
  turnos: Turno[];
  perfis: PerfilColaborador[];
  config: ConfigEscala;
}

export class EscalaTrocaService {
  // -------------------------------------------------------- minha escala

  /** A escala publicada da pessoa num período: só o que é dela, o próximo dia de trabalho e a próxima folga. */
  static async minhaEscala(organizacaoId: string, usuarioId: string, inicio: string, fim: string) {
    const linhas = await repoTurno()
      .createQueryBuilder('t')
      .innerJoin(Escala, 'e', 'e.id = t.escala_id')
      .where('t.organizacao_id = :organizacaoId AND t.usuario_id = :usuarioId', { organizacaoId, usuarioId })
      .andWhere("e.simulacao = false AND e.status = 'PUBLICADA'")
      .andWhere('t.data BETWEEN :inicio AND :fim', { inicio, fim })
      .orderBy('t.data', 'ASC')
      .getMany();
    const turnos = linhas.map(turnoParaUtil);

    const hoje = new Date().toISOString().slice(0, 10);
    const futuros = await repoTurno()
      .createQueryBuilder('t')
      .innerJoin(Escala, 'e', 'e.id = t.escala_id')
      .where('t.organizacao_id = :organizacaoId AND t.usuario_id = :usuarioId', { organizacaoId, usuarioId })
      .andWhere("e.simulacao = false AND e.status = 'PUBLICADA'")
      .andWhere('t.data >= :hoje', { hoje })
      .orderBy('t.data', 'ASC')
      .limit(40)
      .getMany();
    const proximoTrabalho = futuros.find((t) => t.tipo === 'TRABALHO');
    const proximaFolga = futuros.find((t) => t.tipo === 'FOLGA');

    // quem divide o dia com a pessoa (só nomes e horários, nunca dados de acesso)
    const colegas = await this.colegasDeTrabalho(organizacaoId, usuarioId, inicio, fim);
    const cadastro = await AppDataSource.getRepository(EscalaColaborador).findOne({ where: { organizacaoId, usuarioId } });
    return {
      status: cadastro?.status ?? 'ATIVO',
      recado: cadastro?.recado ? { texto: cadastro.recado, em: cadastro.recadoEm } : null,
      turnos,
      proximoTrabalho: proximoTrabalho ? turnoParaUtil(proximoTrabalho) : null,
      proximaFolga: proximaFolga ? turnoParaUtil(proximaFolga) : null,
      colegas,
    };
  }

  /** Nome e horário de quem trabalha nos mesmos dias — para a pessoa saber com quem vai estar e escolher com quem trocar. */
  private static async colegasDeTrabalho(organizacaoId: string, usuarioId: string, inicio: string, fim: string) {
    const linhas = await repoTurno()
      .createQueryBuilder('t')
      .innerJoin(Escala, 'e', 'e.id = t.escala_id')
      .where('t.organizacao_id = :organizacaoId AND t.usuario_id != :usuarioId', { organizacaoId, usuarioId })
      .andWhere("e.simulacao = false AND e.status = 'PUBLICADA'")
      .andWhere('t.data BETWEEN :inicio AND :fim', { inicio, fim })
      .orderBy('t.data', 'ASC')
      .getMany();
    const ids = [...new Set(linhas.map((l) => l.usuarioId))];
    const usuarios = ids.length > 0 ? await repoUsuario().find({ where: { organizacaoId, id: In(ids) } }) : [];
    const nomes = new Map(usuarios.map((u) => [u.id, { nome: u.nome, icone: u.icone }]));
    return {
      pessoas: ids.map((id) => ({ usuarioId: id, ...(nomes.get(id) ?? { nome: 'Colega', icone: '🙂' }) })).sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
      turnos: linhas.map((l) => ({ usuarioId: l.usuarioId, data: l.data, tipo: l.tipo, inicio: l.inicio, fim: l.fim, setor: l.setor })),
    };
  }

  // ----------------------------------------------------------- contexto

  /** A escala oficial (publicada) que contém o dia e onde a pessoa tem lançamento. */
  private static async contextoDaEscala(organizacaoId: string, usuarioId: string, data: string): Promise<ContextoEscala> {
    const candidatas = await repoEscala()
      .createQueryBuilder('e')
      .where("e.organizacao_id = :organizacaoId AND e.simulacao = false AND e.status = 'PUBLICADA'", { organizacaoId })
      .andWhere('e.data_inicio <= :data AND e.data_fim >= :data', { data })
      .getMany();
    for (const escala of candidatas) {
      const linhas = await repoTurno().find({ where: { escalaId: escala.id } });
      if (!linhas.some((t) => t.usuarioId === usuarioId && t.data === data)) continue;
      const turnos = linhas.map(turnoParaUtil);
      const ids = new Set(turnos.map((t) => t.usuarioId));
      const config = await EscalaCadastroService.obterConfig(organizacaoId);
      const perfis = comModeloForcado((await EscalaCadastroService.carregarPerfis(organizacaoId, false)).filter((p) => ids.has(p.usuarioId)), escala.modeloForcado, config.cargaCincoDoisMin);
      return { escala, turnos, perfis, config };
    }
    throw new AppError(`Não há escala publicada com você em ${fmt(data)}.`, 400);
  }

  private static conflitosNovos(ctx: ContextoEscala, mudancas: MudancaDeTurno[]): Conflito[] {
    const entrada = { inicio: ctx.escala.dataInicio, fim: ctx.escala.dataFim, perfis: ctx.perfis, config: ctx.config };
    const antes = new Set(validarEscala({ ...entrada, turnos: ctx.turnos }).map(chaveConflito));
    return validarEscala({ ...entrada, turnos: comMudancas(ctx.turnos, mudancas) })
      .filter((c) => c.gravidade !== 'INFO' && !antes.has(chaveConflito(c)))
      .slice(0, 40);
  }

  private static pedidoDe(solicitanteId: string, dto: TrocaDTO): PedidoDeTroca {
    return {
      tipo: dto.tipo,
      solicitanteId,
      destinatarioId: dto.destinatarioId ?? null,
      dataOrigem: dto.dataOrigem,
      dataDestino: dto.dataDestino ?? null,
      inicioDesejado: dto.inicioDesejado ?? null,
      fimDesejado: dto.fimDesejado ?? null,
      motivo: dto.motivo,
    };
  }

  private static async nomesDe(organizacaoId: string, ids: string[]) {
    const usuarios = ids.length > 0 ? await repoUsuario().find({ where: { organizacaoId, id: In(ids) } }) : [];
    const mapa = new Map(usuarios.map((u) => [u.id, u.nome]));
    return (id: string) => mapa.get(id) ?? 'colega';
  }

  private static async gerentes(organizacaoId: string): Promise<string[]> {
    const lista = await repoUsuario().find({ where: { organizacaoId, ativo: true, perfil: In([PerfilUsuario.ADMIN, PerfilUsuario.GERENTE]) } });
    return lista.map((u) => u.id);
  }

  // ---------------------------------------------------------- pedidos

  static async solicitar(organizacaoId: string, solicitanteId: string, dto: TrocaDTO) {
    if (dto.destinatarioId === solicitanteId) throw new AppError('Você não pode escolher a si mesmo(a).', 400);
    const ctx = await this.contextoDaEscala(organizacaoId, solicitanteId, dto.dataOrigem);
    if (dto.dataOrigem < new Date(Date.now() - 86400000).toISOString().slice(0, 10)) throw new AppError('Esse dia já passou.', 400);
    if (dto.destinatarioId && !ctx.perfis.some((p) => p.usuarioId === dto.destinatarioId)) throw new AppError('Esse colega não está na escala.', 400);

    const nomes = await this.nomesDe(organizacaoId, [solicitanteId, dto.destinatarioId ?? solicitanteId]);
    const resultado = aplicarPedido(this.pedidoDe(solicitanteId, dto), ctx.turnos, nomes);
    if (!resultado.ok) throw new AppError(resultado.motivo, 400);

    const duplicado = await repoTroca().findOne({ where: { organizacaoId, solicitanteId, tipo: dto.tipo, dataOrigem: dto.dataOrigem, status: In(['AGUARDANDO_COLEGA', 'AGUARDANDO_APROVACAO']) } });
    if (duplicado) throw AppError.conflict('Você já tem um pedido desse tipo em aberto para esse dia.');

    const exigeAceite = !!dto.destinatarioId && ctx.config.trocas?.exigirAceiteColega !== false;
    const troca = await repoTroca().save(
      repoTroca().create({
        organizacaoId,
        escalaId: ctx.escala.id,
        tipo: dto.tipo,
        status: exigeAceite ? 'AGUARDANDO_COLEGA' : 'AGUARDANDO_APROVACAO',
        solicitanteId,
        destinatarioId: dto.destinatarioId ?? null,
        dataOrigem: dto.dataOrigem,
        dataDestino: dto.dataDestino ?? null,
        inicioDesejado: dto.inicioDesejado ?? null,
        fimDesejado: dto.fimDesejado ?? null,
        motivo: dto.motivo,
        conflitos: this.conflitosNovos(ctx, resultado.mudancas),
      }),
    );

    const quem = nomes(solicitanteId);
    if (exigeAceite && dto.destinatarioId) {
      await EscalaNotificacaoService.notificar(organizacaoId, [dto.destinatarioId], 'troca_pedido', `${quem} pediu uma ${ROTULO_TIPO[dto.tipo]} com você`, `Dia ${fmt(dto.dataOrigem)}. Responda em "Minha escala".`);
    } else {
      await EscalaNotificacaoService.notificar(organizacaoId, await this.gerentes(organizacaoId), 'troca_aprovacao', `${quem}: ${ROTULO_TIPO[dto.tipo]} aguardando aprovação`, `Dia ${fmt(dto.dataOrigem)}.`);
    }
    return troca;
  }

  static async responderColega(organizacaoId: string, usuarioId: string, id: string, aceitar: boolean) {
    const troca = await this.obter(organizacaoId, id);
    if (troca.destinatarioId !== usuarioId) throw AppError.forbidden('Esse pedido não é para você.');
    if (troca.status !== 'AGUARDANDO_COLEGA') throw AppError.conflict('Esse pedido não está mais esperando a sua resposta.');
    const nomes = await this.nomesDe(organizacaoId, [troca.solicitanteId, usuarioId]);
    troca.respostaColega = aceitar ? 'ACEITOU' : 'RECUSOU';
    troca.status = aceitar ? 'AGUARDANDO_APROVACAO' : 'RECUSADA';
    if (!aceitar) {
      troca.decididoPorNome = nomes(usuarioId);
      troca.decididoEm = new Date();
    }
    await repoTroca().save(troca);
    if (aceitar) {
      await EscalaNotificacaoService.notificar(organizacaoId, [troca.solicitanteId], 'troca_aceita', `${nomes(usuarioId)} aceitou a ${ROTULO_TIPO[troca.tipo]}`, 'Agora o gerente precisa aprovar.');
      await EscalaNotificacaoService.notificar(organizacaoId, await this.gerentes(organizacaoId), 'troca_aprovacao', `${nomes(troca.solicitanteId)}: ${ROTULO_TIPO[troca.tipo]} aguardando aprovação`, `Dia ${fmt(troca.dataOrigem)}; o colega já aceitou.`);
    } else {
      await EscalaNotificacaoService.notificar(organizacaoId, [troca.solicitanteId], 'troca_recusada', `${nomes(usuarioId)} recusou a ${ROTULO_TIPO[troca.tipo]}`, `Dia ${fmt(troca.dataOrigem)}.`);
    }
    return troca;
  }

  static async cancelar(organizacaoId: string, usuarioId: string, id: string) {
    const troca = await this.obter(organizacaoId, id);
    if (troca.solicitanteId !== usuarioId) throw AppError.forbidden('Só quem pediu pode cancelar.');
    if (FINAIS.includes(troca.status)) throw AppError.conflict('Esse pedido já foi encerrado.');
    troca.status = 'CANCELADA';
    await repoTroca().save(troca);
    if (troca.destinatarioId) await EscalaNotificacaoService.notificar(organizacaoId, [troca.destinatarioId], 'troca_cancelada', 'Um pedido de troca com você foi cancelado', `Dia ${fmt(troca.dataOrigem)}.`);
    return troca;
  }

  static async obter(organizacaoId: string, id: string): Promise<EscalaTroca> {
    const troca = await repoTroca().findOne({ where: { id, organizacaoId } });
    if (!troca) throw AppError.notFound('Pedido', id);
    return troca;
  }

  /** Pedidos em que a pessoa é quem pediu ou o colega envolvido. */
  static async minhas(organizacaoId: string, usuarioId: string) {
    const lista = await repoTroca().find({ where: [{ organizacaoId, solicitanteId: usuarioId }, { organizacaoId, destinatarioId: usuarioId }], order: { criadoEm: 'DESC' }, take: 60 });
    return this.comNomes(organizacaoId, lista);
  }

  static async listarGestao(organizacaoId: string, status?: StatusTroca) {
    const lista = await repoTroca().find({ where: status ? { organizacaoId, status } : { organizacaoId }, order: { criadoEm: 'DESC' }, take: 200 });
    return this.comNomes(organizacaoId, lista);
  }

  private static async comNomes(organizacaoId: string, lista: EscalaTroca[]) {
    const nomes = await this.nomesDe(organizacaoId, [...new Set(lista.flatMap((t) => [t.solicitanteId, t.destinatarioId].filter((v): v is string => !!v)))]);
    return lista.map((t) => ({ ...t, solicitanteNome: nomes(t.solicitanteId), destinatarioNome: t.destinatarioId ? nomes(t.destinatarioId) : null }));
  }

  // ----------------------------------------------------------- decisão

  static async decidir(organizacaoId: string, id: string, dto: { aprovar: boolean; motivo?: string; confirmarConflitos: boolean }, autor: AutorEscala) {
    const troca = await this.obter(organizacaoId, id);
    if (troca.status !== 'AGUARDANDO_APROVACAO') throw AppError.conflict(troca.status === 'AGUARDANDO_COLEGA' ? 'O colega ainda não respondeu.' : 'Esse pedido já foi encerrado.');
    if (autor.id === troca.solicitanteId || autor.id === troca.destinatarioId) throw AppError.forbidden('Quem participa do pedido não pode aprová-lo. Outro gerente precisa decidir.');

    const nomes = await this.nomesDe(organizacaoId, [troca.solicitanteId, troca.destinatarioId ?? troca.solicitanteId]);
    if (!dto.aprovar) {
      Object.assign(troca, { status: 'RECUSADA' as const, decididoPorNome: autor.nome, decididoEm: new Date(), decisaoMotivo: dto.motivo ?? null });
      await repoTroca().save(troca);
      await EscalaNotificacaoService.notificar(organizacaoId, [troca.solicitanteId, ...(troca.destinatarioId ? [troca.destinatarioId] : [])], 'troca_recusada', `Pedido de ${ROTULO_TIPO[troca.tipo]} recusado`, dto.motivo ? `Dia ${fmt(troca.dataOrigem)}: ${dto.motivo}` : `Dia ${fmt(troca.dataOrigem)}.`);
      await AuditoriaService.registrar(organizacaoId, autor, 'escala.troca_recusada', `${nomes(troca.solicitanteId)}: ${ROTULO_TIPO[troca.tipo]} de ${fmt(troca.dataOrigem)}.`);
      return troca;
    }

    // o estado da escala pode ter mudado desde o pedido: confere tudo de novo
    const ctx = await this.contextoDaEscala(organizacaoId, troca.solicitanteId, troca.dataOrigem);
    const resultado = aplicarPedido(
      { tipo: troca.tipo, solicitanteId: troca.solicitanteId, destinatarioId: troca.destinatarioId, dataOrigem: troca.dataOrigem, dataDestino: troca.dataDestino, inicioDesejado: troca.inicioDesejado, fimDesejado: troca.fimDesejado, motivo: troca.motivo },
      ctx.turnos,
      nomes,
    );
    if (!resultado.ok) throw AppError.conflict(`A escala mudou e o pedido não é mais possível: ${resultado.motivo}`);
    const novos = this.conflitosNovos(ctx, resultado.mudancas);
    const graves = novos.filter((c) => c.gravidade === 'ERRO');
    if (graves.length > 0 && !dto.confirmarConflitos) {
      throw new AppError(`Aprovar cria ${graves.length} conflito(s) grave(s) na escala. Revise ou confirme mesmo assim.`, 409, { codigo: 'CONFLITOS_NA_TROCA', conflitos: graves.slice(0, 20) });
    }

    await AppDataSource.transaction(async (m) => {
      for (const mud of resultado.mudancas) {
        const d = mud.depois;
        await m.getRepository(EscalaTurno).update(
          { escalaId: ctx.escala.id, usuarioId: mud.usuarioId, data: mud.data },
          { tipo: d.tipo, inicio: d.inicio, fim: d.fim, intervaloInicio: d.intervaloInicio, intervaloFim: d.intervaloFim, setor: d.setor, funcao: d.funcao, cobrindoUsuarioId: d.cobrindoUsuarioId, reforco: d.reforco, modeloNome: d.modeloNome, origem: d.origem, observacao: d.observacao },
        );
        await m.getRepository(EscalaHistorico).insert({
          organizacaoId,
          escalaId: ctx.escala.id,
          versao: ctx.escala.versao,
          acao: 'troca.aprovada',
          usuarioAlvoId: mud.usuarioId,
          data: mud.data,
          antes: mud.antes ? { tipo: mud.antes.tipo, inicio: mud.antes.inicio, fim: mud.antes.fim, setor: mud.antes.setor } : undefined,
          depois: { tipo: mud.depois.tipo, inicio: mud.depois.inicio, fim: mud.depois.fim, setor: mud.depois.setor },
          motivo: `${ROTULO_TIPO[troca.tipo]} aprovada${dto.motivo ? `: ${dto.motivo}` : ''}`,
          autorNome: autor.nome,
        });
      }
      Object.assign(troca, { status: 'APROVADA' as const, decididoPorNome: autor.nome, decididoEm: new Date(), decisaoMotivo: dto.motivo ?? null, conflitos: novos });
      await m.getRepository(EscalaTroca).save(troca);
    });
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.troca_aprovada', `${nomes(troca.solicitanteId)}: ${ROTULO_TIPO[troca.tipo]} de ${fmt(troca.dataOrigem)}${graves.length > 0 ? ' (aprovada com conflitos confirmados)' : ''}.`);
    const envolvidos = [troca.solicitanteId, ...(troca.destinatarioId ? [troca.destinatarioId] : [])];
    await EscalaNotificacaoService.notificar(organizacaoId, envolvidos, 'troca_aprovada', `${ROTULO_TIPO[troca.tipo][0].toUpperCase()}${ROTULO_TIPO[troca.tipo].slice(1)} aprovada`, `Dia ${fmt(troca.dataOrigem)}${troca.dataDestino ? ` e ${fmt(troca.dataDestino)}` : ''}. A sua escala já está atualizada.`);
    return troca;
  }
}
