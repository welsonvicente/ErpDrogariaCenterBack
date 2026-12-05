import { In } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import { AusenciaDTO, RemoverFuncaoDTO, TurnoDTO } from '../dtos/escala.dto';
import { Escala, EscalaAusencia, EscalaHistorico, EscalaTurno } from '../models/Escala';
import { Usuario } from '../models/Usuario';
import { AppError } from '../utils/AppError';
import { ROTULO_SETOR_CURTO } from '../utils/escalas/tipos';
import { AuditoriaService } from './AuditoriaService';
import { AutorEscala, EscalaCadastroService } from './EscalaCadastroService';
import { EscalaNotificacaoService } from './EscalaNotificacaoService';
import { EscalaService } from './EscalaService';

const repoAusencia = () => AppDataSource.getRepository(EscalaAusencia);
const repoEscala = () => AppDataSource.getRepository(Escala);
const repoTurno = () => AppDataSource.getRepository(EscalaTurno);
const repoUsuario = () => AppDataSource.getRepository(Usuario);

const fmtData = (d: string) => d.split('-').reverse().join('/');
const ROTULO_TIPO: Record<string, string> = { FERIAS: 'férias', ATESTADO: 'atestado', AFASTAMENTO: 'afastamento', OUTRO: 'ausência' };

export interface ResultadoReorganizacao {
  /** Escalas em rascunho/aprovadas que foram refeitas automaticamente. */
  reorganizadas: Array<{ id: string; nome: string }>;
  /** Escalas já publicadas que a mudança atinge e que NÃO foram mexidas (o gerente decide). */
  publicadasAfetadas: Array<{ id: string; nome: string }>;
  /** Escalas já publicadas em que só o dia de loja fechada foi ajustado (quem trabalhava passou para folga). */
  publicadasAjustadas: Array<{ id: string; nome: string; pessoas: number }>;
}

/**
 * Ausências por período (férias etc.) e retirada de funções. Depois de cada mudança, as escalas em aberto
 * que cobrem o período são geradas de novo, mantendo o que foi editado à mão; as já publicadas só são avisadas.
 */
export class EscalaReorganizacaoService {
  static async listarAusencias(organizacaoId: string, usuarioId?: string) {
    const linhas = await repoAusencia().find({ where: { organizacaoId, ...(usuarioId ? { usuarioId } : {}) }, order: { dataInicio: 'DESC' } });
    const usuarios = await repoUsuario().find({ where: { organizacaoId, id: In([...new Set(linhas.map((l) => l.usuarioId))]) } });
    const nome = new Map(usuarios.map((u) => [u.id, u.nome]));
    return linhas.map((l) => ({ id: l.id, usuarioId: l.usuarioId, nome: nome.get(l.usuarioId) ?? '—', tipo: l.tipo, dataInicio: l.dataInicio, dataFim: l.dataFim, observacao: l.observacao, criadoPorNome: l.criadoPorNome, criadoEm: l.criadoEm }));
  }

  /** Refaz as escalas oficiais em aberto que cruzam o período; lista as publicadas em que a pessoa aparece. */
  private static async reorganizar(organizacaoId: string, usuarioId: string | null, inicio: string, fim: string, motivo: string, autor: AutorEscala): Promise<ResultadoReorganizacao> {
    const candidatas = await repoEscala()
      .createQueryBuilder('e')
      .where('e.organizacao_id = :organizacaoId AND e.simulacao = false', { organizacaoId })
      .andWhere("e.status IN ('RASCUNHO', 'APROVADA', 'PUBLICADA')")
      .andWhere('e.data_inicio <= :fim AND e.data_fim >= :inicio', { inicio, fim })
      .orderBy('e.data_inicio', 'ASC')
      .getMany();
    const resultado: ResultadoReorganizacao = { reorganizadas: [], publicadasAfetadas: [], publicadasAjustadas: [] };
    for (const e of candidatas) {
      if (e.status === 'PUBLICADA') {
        const aparece = await repoTurno().count({ where: { escalaId: e.id, ...(usuarioId ? { usuarioId } : {}) } });
        if (aparece > 0) resultado.publicadasAfetadas.push({ id: e.id, nome: e.nome });
        continue;
      }
      await EscalaService.regerar(organizacaoId, e.id, { preservarManuais: true, motivo }, autor);
      resultado.reorganizadas.push({ id: e.id, nome: e.nome });
    }
    return resultado;
  }

  /**
   * A loja não abre neste dia. As escalas em aberto são refeitas sozinhas (ninguém é escalado nem exigido nesse dia e
   * os outros dias se ajustam); nas já publicadas, quem trabalhava no dia passa para folga e é avisado.
   */
  static async fecharDia(organizacaoId: string, data: string, motivo: string | null, autor: AutorEscala): Promise<ResultadoReorganizacao> {
    await EscalaCadastroService.fecharDia(organizacaoId, data, motivo, autor);
    const texto = `Loja fechada em ${fmtData(data)}${motivo?.trim() ? ` (${motivo.trim()})` : ''}`;
    const resultado = await this.reorganizar(organizacaoId, null, data, data, texto, autor);
    const restantes: Array<{ id: string; nome: string }> = [];
    for (const e of resultado.publicadasAfetadas) {
      const trabalhavam = await repoTurno().find({ where: { escalaId: e.id, data, tipo: 'TRABALHO' } });
      if (trabalhavam.length === 0) {
        restantes.push(e);
        continue;
      }
      const escala = await repoEscala().findOne({ where: { id: e.id, organizacaoId } });
      for (const t of trabalhavam) {
        await repoTurno().update(
          { id: t.id },
          { tipo: 'FOLGA', inicio: null, fim: null, intervaloInicio: null, intervaloFim: null, setor: null, funcao: null, cobrindoUsuarioId: null, reforco: false, modeloNome: null, origem: 'MANUAL', observacao: 'Loja fechada neste dia.' },
        );
        await AppDataSource.getRepository(EscalaHistorico).insert({
          organizacaoId,
          escalaId: e.id,
          versao: escala?.versao ?? 1,
          acao: 'turno.loja_fechada',
          usuarioAlvoId: t.usuarioId,
          data,
          antes: { tipo: t.tipo, inicio: t.inicio, fim: t.fim, setor: t.setor },
          depois: { tipo: 'FOLGA', observacao: 'Loja fechada neste dia.' },
          motivo: texto,
          autorNome: autor.nome,
        });
      }
      await EscalaNotificacaoService.notificar(organizacaoId, trabalhavam.map((t) => t.usuarioId), 'turno_alterado', `A loja fecha em ${fmtData(data).slice(0, 5)}`, motivo?.trim() || 'Você está de folga nesse dia.');
      resultado.publicadasAjustadas.push({ id: e.id, nome: e.nome, pessoas: trabalhavam.length });
    }
    resultado.publicadasAfetadas = restantes;
    return resultado;
  }

  /** A loja volta a abrir neste dia: as escalas em aberto são refeitas; as publicadas só são listadas (o gerente decide). */
  static async reabrirDia(organizacaoId: string, data: string, autor: AutorEscala): Promise<ResultadoReorganizacao> {
    await EscalaCadastroService.reabrirDia(organizacaoId, data, autor);
    return this.reorganizar(organizacaoId, null, data, data, `Loja reaberta em ${fmtData(data)}`, autor);
  }

  static async registrarAusencia(organizacaoId: string, dto: AusenciaDTO, autor: AutorEscala) {
    const usuario = await repoUsuario().findOne({ where: { id: dto.usuarioId, organizacaoId } });
    if (!usuario) throw AppError.notFound('Usuário', dto.usuarioId);
    const sobreposta = await repoAusencia()
      .createQueryBuilder('a')
      .where('a.organizacao_id = :organizacaoId AND a.usuario_id = :usuarioId', { organizacaoId, usuarioId: dto.usuarioId })
      .andWhere('a.data_inicio <= :fim AND a.data_fim >= :inicio', { inicio: dto.dataInicio, fim: dto.dataFim })
      .getOne();
    if (sobreposta) {
      throw AppError.conflict(`${usuario.nome} já tem ${ROTULO_TIPO[sobreposta.tipo] ?? 'ausência'} de ${fmtData(sobreposta.dataInicio)} a ${fmtData(sobreposta.dataFim)}. Remova ou ajuste esse período antes.`);
    }
    const ausencia = await repoAusencia().save(
      repoAusencia().create({ organizacaoId, usuarioId: dto.usuarioId, tipo: dto.tipo, dataInicio: dto.dataInicio, dataFim: dto.dataFim, observacao: dto.observacao ?? null, criadoPorNome: autor.nome }),
    );
    const periodo = `${fmtData(dto.dataInicio)} a ${fmtData(dto.dataFim)}`;
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.ausencia_registrada', `${usuario.nome}: ${ROTULO_TIPO[dto.tipo]} de ${periodo}.`);
    await EscalaNotificacaoService.notificar(organizacaoId, [dto.usuarioId], 'AUSENCIA', `Seu período de ${ROTULO_TIPO[dto.tipo]} foi registrado`, `${periodo}${dto.observacao ? ` — ${dto.observacao}` : ''}`);
    const resultado = await this.reorganizar(organizacaoId, dto.usuarioId, dto.dataInicio, dto.dataFim, `${usuario.nome}: ${ROTULO_TIPO[dto.tipo]} de ${periodo}`, autor);
    return { ausencia, ...resultado };
  }

  static async removerAusencia(organizacaoId: string, id: string, autor: AutorEscala) {
    const ausencia = await repoAusencia().findOne({ where: { id, organizacaoId } });
    if (!ausencia) throw AppError.notFound('Ausência', id);
    const usuario = await repoUsuario().findOne({ where: { id: ausencia.usuarioId, organizacaoId } });
    await repoAusencia().remove(ausencia);
    const periodo = `${fmtData(ausencia.dataInicio)} a ${fmtData(ausencia.dataFim)}`;
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.ausencia_removida', `${usuario?.nome ?? ausencia.usuarioId}: ${ROTULO_TIPO[ausencia.tipo]} de ${periodo} removida.`);
    return this.reorganizar(organizacaoId, ausencia.usuarioId, ausencia.dataInicio, ausencia.dataFim, `${usuario?.nome ?? ''}: ${ROTULO_TIPO[ausencia.tipo]} de ${periodo} removida`, autor);
  }

  /**
   * Tira uma função da pessoa num dia ("DIA") ou também do cadastro ("SEMPRE"). No dia, ela passa para outra
   * função que já exerce; se não tiver outra, fica de folga. Em escala aberta, o resto se reorganiza sozinho.
   */
  static async removerFuncao(organizacaoId: string, escalaId: string, dto: RemoverFuncaoDTO, autor: AutorEscala) {
    const escala = await EscalaService.obter(organizacaoId, escalaId);
    if (escala.status === 'ARQUIVADA') throw AppError.conflict('Escala arquivada não pode ser editada.');
    const perfis = await EscalaCadastroService.carregarPerfis(organizacaoId, false);
    const pessoa = perfis.find((p) => p.usuarioId === dto.usuarioId);
    if (!pessoa) throw new AppError('Essa pessoa não está cadastrada na escala.', 400);

    const funcoes: string[] = [pessoa.setorPrincipal, ...pessoa.setoresExtras.filter((s) => s !== pessoa.setorPrincipal)];
    if (pessoa.podeSubstituirEntrega && pessoa.substitutoAtivo && !funcoes.includes('ENTREGAS')) funcoes.push('ENTREGAS');
    const restantes = funcoes.filter((s) => s !== dto.setor);
    const turno = await repoTurno().findOne({ where: { escalaId, usuarioId: dto.usuarioId, data: dto.data } });
    const noSetor = !!turno && turno.tipo === 'TRABALHO' && turno.setor === dto.setor;

    if (dto.escopo === 'DIA' && !noSetor) {
      throw new AppError(`${pessoa.nome} não está em ${ROTULO_SETOR_CURTO[dto.setor]} em ${fmtData(dto.data)}.`, 400);
    }
    if (dto.escopo === 'SEMPRE') await EscalaCadastroService.removerFuncao(organizacaoId, dto.usuarioId, dto.setor, autor);

    const avisos: string[] = [];
    if (noSetor && turno) {
      const motivo = dto.motivo ?? (dto.escopo === 'SEMPRE' ? `Função ${ROTULO_SETOR_CURTO[dto.setor]} removida do cadastro` : `Sem a função ${ROTULO_SETOR_CURTO[dto.setor]} neste dia`);
      const base = { usuarioId: dto.usuarioId, data: dto.data, motivo };
      const entrada: TurnoDTO =
        restantes.length > 0
          ? { ...base, tipo: 'TRABALHO', inicio: turno.inicio, fim: turno.fim, intervaloInicio: turno.intervaloInicio, intervaloFim: turno.intervaloFim, setor: restantes[0] as TurnoDTO['setor'], funcao: null, cobrindoUsuarioId: null, observacao: null }
          : { ...base, tipo: 'FOLGA', observacao: 'Sem função neste dia' };
      await EscalaService.salvarTurno(organizacaoId, escalaId, entrada, autor);
      avisos.push(restantes.length > 0 ? `${pessoa.nome} passou para ${ROTULO_SETOR_CURTO[restantes[0] as keyof typeof ROTULO_SETOR_CURTO]} em ${fmtData(dto.data)}.` : `${pessoa.nome} não tem outra função e ficou de folga em ${fmtData(dto.data)}.`);
    }
    if (dto.escopo === 'SEMPRE') avisos.push(`A função ${ROTULO_SETOR_CURTO[dto.setor]} saiu do cadastro de ${pessoa.nome}; as próximas escalas já seguem isso.`);

    let reorganizada = false;
    const atual = await EscalaService.obter(organizacaoId, escalaId);
    if (atual.status === 'RASCUNHO' || atual.status === 'APROVADA') {
      await EscalaService.regerar(organizacaoId, escalaId, { preservarManuais: true, motivo: `Reorganização: ${pessoa.nome} sem ${ROTULO_SETOR_CURTO[dto.setor]}` }, autor);
      reorganizada = true;
    }
    if (reorganizada) avisos.push('O restante da escala foi reorganizado, mantendo o que você editou à mão.');
    else avisos.push('Esta escala já está publicada, então só esse dia foi alterado. Para reorganizar o resto, duplique a escala e gere de novo.');
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.funcao_removida_dia', `${pessoa.nome}: ${ROTULO_SETOR_CURTO[dto.setor]} (${dto.escopo === 'SEMPRE' ? 'sempre' : fmtData(dto.data)}) na escala ${escala.nome}.`);
    return { detalhe: await EscalaService.detalhe(organizacaoId, escalaId), avisos };
  }
}
