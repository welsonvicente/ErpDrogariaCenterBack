import { In } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import { AjusteDTO } from '../dtos/ponto.dto';
import { MetodoPonto, MetodoRegistro, OrigemBatida, PontoColaborador, PontoRegistro, TipoBatida } from '../models/Ponto';
import { Usuario } from '../models/Usuario';
import { AppError } from '../utils/AppError';
import { diaLocal, horaLocal, inicioDoDiaLocal, intervaloDoMes } from '../utils/ponto';
import { AutorPonto, PontoAdminService } from './PontoAdminService';

const repo = () => AppDataSource.getRepository(PontoRegistro);

export interface BatidaDoDia {
  id: string;
  nsr: number;
  tipo: TipoBatida;
  registradoEm: Date;
  hora: string;
  metodo: MetodoRegistro;
  origem: OrigemBatida;
  justificativa: string | null;
  criadoPorNome: string | null;
  temFoto: boolean;
  /** Anulada por um cancelamento (continua aparecendo, riscada — nada some do histórico). */
  cancelada: boolean;
  canceladaPorNsr: number | null;
}

/** Soma o tempo trabalhado: de cada ENTRADA/RETORNO até a próxima SAÍDA. Sequência quebrada → "incompleto". */
export function calcularMinutosDoDia(batidas: Array<{ tipo: TipoBatida; registradoEm: Date }>): { minutos: number; incompleto: boolean } {
  let aberto: Date | null = null;
  let minutos = 0;
  let incompleto = false;
  for (const b of [...batidas].sort((x, y) => x.registradoEm.getTime() - y.registradoEm.getTime())) {
    if (b.tipo === TipoBatida.ENTRADA || b.tipo === TipoBatida.RETORNO_INTERVALO) {
      if (aberto) incompleto = true;
      aberto = b.registradoEm;
    } else if (b.tipo === TipoBatida.SAIDA || b.tipo === TipoBatida.SAIDA_INTERVALO) {
      if (aberto) minutos += Math.round((b.registradoEm.getTime() - aberto.getTime()) / 60000);
      else incompleto = true;
      aberto = null;
    }
  }
  if (aberto) incompleto = true;
  return { minutos, incompleto };
}

export class PontoRegistroService {
  /** Batidas (sem as linhas de cancelamento) de um período, já marcando as que foram anuladas. */
  private static async batidasDoPeriodo(organizacaoId: string, inicio: Date, fim: Date, usuarioId?: string): Promise<BatidaDoDia[]> {
    const consulta = repo()
      .createQueryBuilder('r')
      .select(['r.id', 'r.nsr', 'r.usuarioId', 'r.usuarioNome', 'r.tipo', 'r.registradoEm', 'r.metodo', 'r.origem', 'r.justificativa', 'r.criadoPorNome', 'r.cancelaRegistroId'])
      .addSelect('(r.foto IS NOT NULL)', 'tem_foto')
      .where('r.organizacao_id = :organizacaoId AND r.registrado_em >= :inicio AND r.registrado_em < :fim AND r.tipo != :cancel', { organizacaoId, inicio, fim, cancel: TipoBatida.CANCELAMENTO })
      .orderBy('r.registrado_em', 'ASC');
    if (usuarioId) consulta.andWhere('r.usuario_id = :usuarioId', { usuarioId });
    const { entities, raw } = await consulta.getRawAndEntities();

    const ids = entities.map((e) => e.id);
    const cancelamentos = ids.length ? await repo().find({ where: { organizacaoId, cancelaRegistroId: In(ids) }, select: ['cancelaRegistroId', 'nsr'] }) : [];
    return entities.map((e, i) => {
      const cancelamento = cancelamentos.find((c) => c.cancelaRegistroId === e.id);
      return {
        id: e.id,
        nsr: e.nsr,
        tipo: e.tipo,
        registradoEm: e.registradoEm,
        hora: '',
        metodo: e.metodo,
        origem: e.origem,
        justificativa: e.justificativa,
        criadoPorNome: e.criadoPorNome,
        temFoto: raw[i]?.tem_foto === true || raw[i]?.tem_foto === 't',
        cancelada: !!cancelamento,
        canceladaPorNsr: cancelamento?.nsr ?? null,
        // guardados só para quem monta a resposta:
        ...({ usuarioId: e.usuarioId, usuarioNome: e.usuarioNome } as object),
      } as BatidaDoDia;
    });
  }

  /** O que aconteceu hoje: cada pessoa habilitada, com as batidas do dia e a última. */
  static async hoje(organizacaoId: string) {
    const config = await PontoAdminService.obterConfig(organizacaoId);
    const dia = diaLocal(new Date(), config.fusoHorario);
    const inicio = inicioDoDiaLocal(dia, config.fusoHorario);
    const fim = new Date(inicio.getTime() + 24 * 3600 * 1000);
    const [batidas, colabs, usuarios] = await Promise.all([
      this.batidasDoPeriodo(organizacaoId, inicio, fim),
      AppDataSource.getRepository(PontoColaborador).find({ where: { organizacaoId, ativo: true } }),
      AppDataSource.getRepository(Usuario).find({ where: { organizacaoId, ativo: true } }),
    ]);
    const pessoas = colabs.flatMap((c) => {
      const u = usuarios.find((x) => x.id === c.usuarioId);
      return u ? [{ usuarioId: u.id, nome: u.nome, icone: u.icone, metodo: c.metodo }] : [];
    });
    return {
      dia,
      pessoas: pessoas
        .map((p) => {
          const dele = batidas
            .filter((b) => (b as unknown as { usuarioId: string }).usuarioId === p.usuarioId)
            .map((b) => ({ ...b, hora: horaLocal(b.registradoEm, config.fusoHorario) }));
          const validas = dele.filter((b) => !b.cancelada);
          const { minutos, incompleto } = calcularMinutosDoDia(validas);
          return { ...p, batidas: dele, ultima: validas[validas.length - 1] ?? null, minutos, incompleto };
        })
        .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR')),
    };
  }

  /** O espelho do mês: dia a dia, com as batidas, o tempo trabalhado e o total. */
  static async espelho(organizacaoId: string, usuarioId: string, mes: string) {
    const config = await PontoAdminService.obterConfig(organizacaoId);
    const usuario = await AppDataSource.getRepository(Usuario).findOne({ where: { id: usuarioId, organizacaoId } });
    if (!usuario) throw AppError.notFound('Funcionário', usuarioId);

    const { inicio, fim } = intervaloDoMes(mes, config.fusoHorario);
    const batidas = (await this.batidasDoPeriodo(organizacaoId, inicio, fim, usuarioId)).map((b) => ({ ...b, hora: horaLocal(b.registradoEm, config.fusoHorario) }));

    const porDia = new Map<string, BatidaDoDia[]>();
    for (const b of batidas) {
      const dia = diaLocal(b.registradoEm, config.fusoHorario);
      porDia.set(dia, [...(porDia.get(dia) ?? []), b]);
    }
    const dias = [...porDia.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([dia, doDia]) => {
        const { minutos, incompleto } = calcularMinutosDoDia(doDia.filter((b) => !b.cancelada));
        return { dia, batidas: doDia, minutos, incompleto };
      });
    return {
      usuario: { id: usuario.id, nome: usuario.nome },
      mes,
      fusoHorario: config.fusoHorario,
      dias,
      totalMinutos: dias.reduce((s, d) => s + d.minutos, 0),
      diasIncompletos: dias.filter((d) => d.incompleto).length,
    };
  }

  /**
   * Correção feita pelo gestor — SEMPRE com justificativa, e sempre como registro novo (nada é editado):
   * INCLUIR lança uma batida esquecida; CANCELAR anula uma batida errada (a original continua visível).
   */
  static async ajustar(organizacaoId: string, dados: AjusteDTO, autor: AutorPonto) {
    const config = await PontoAdminService.obterConfig(organizacaoId);

    let usuarioId: string;
    let tipo: TipoBatida;
    let registradoEm: Date;
    let cancelaRegistroId: string | null = null;

    if (dados.acao === 'CANCELAR') {
      const alvo = await repo().findOne({ where: { id: dados.registroId, organizacaoId }, select: ['id', 'usuarioId', 'tipo', 'nsr'] });
      if (!alvo) throw AppError.notFound('Batida', dados.registroId);
      if (alvo.tipo === TipoBatida.CANCELAMENTO) throw new AppError('Um cancelamento não pode ser cancelado. Lance a batida de novo, se for o caso.', 409);
      if (await repo().exist({ where: { organizacaoId, cancelaRegistroId: alvo.id } })) throw new AppError('Esta batida já foi cancelada.', 409);
      usuarioId = alvo.usuarioId;
      tipo = TipoBatida.CANCELAMENTO;
      registradoEm = new Date();
      cancelaRegistroId = alvo.id;
    } else {
      const quando = new Date(dados.registradoEm);
      if (quando.getTime() > Date.now() + 5 * 60 * 1000) throw new AppError('Não dá para lançar uma batida no futuro.', 422);
      usuarioId = dados.usuarioId;
      tipo = dados.tipo;
      registradoEm = quando;
    }

    const usuario = await AppDataSource.getRepository(Usuario).findOne({ where: { id: usuarioId, organizacaoId } });
    if (!usuario) throw AppError.notFound('Funcionário', usuarioId);

    const salvo = await AppDataSource.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [organizacaoId]);
      const [{ proximo }] = (await m.query('SELECT COALESCE(MAX(nsr), 0) + 1 AS proximo FROM ponto_registros WHERE organizacao_id = $1', [organizacaoId])) as Array<{ proximo: string }>;
      return m.getRepository(PontoRegistro).save(
        m.getRepository(PontoRegistro).create({
          organizacaoId,
          nsr: Number(proximo),
          usuarioId,
          usuarioNome: usuario.nome,
          tipo,
          registradoEm,
          origem: OrigemBatida.AJUSTE,
          metodo: MetodoRegistro.MANUAL,
          terminalId: null,
          distancia: null,
          latitude: null,
          longitude: null,
          precisaoMetros: null,
          foto: null,
          justificativa: dados.justificativa,
          criadoPorNome: autor.nome,
          cancelaRegistroId,
        }),
      );
    });
    return { id: salvo.id, nsr: salvo.nsr, dia: diaLocal(registradoEm, config.fusoHorario) };
  }

  static async foto(organizacaoId: string, id: string): Promise<Buffer> {
    const registro = await repo().findOne({ where: { id, organizacaoId }, select: ['id', 'foto'] });
    if (!registro?.foto) throw AppError.notFound('Foto da batida', id);
    return registro.foto;
  }
}

export { MetodoPonto };
