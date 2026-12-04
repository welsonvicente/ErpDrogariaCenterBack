import { AppDataSource } from '../config/data-source';
import { EscalaNotificacao } from '../models/Escala';
import { AppError } from '../utils/AppError';

const repo = () => AppDataSource.getRepository(EscalaNotificacao);

/** Avisos para o colaborador (escala publicada, troca respondida…). Aparecem na área "Minha escala". */
export class EscalaNotificacaoService {
  static async notificar(organizacaoId: string, usuarioIds: string[], tipo: string, titulo: string, mensagem: string | null = null) {
    const unicos = [...new Set(usuarioIds)];
    if (unicos.length === 0) return;
    await repo().insert(unicos.map((usuarioId) => ({ organizacaoId, usuarioId, tipo, titulo, mensagem })));
  }

  static async listar(organizacaoId: string, usuarioId: string) {
    const lista = await repo().find({ where: { organizacaoId, usuarioId }, order: { criadoEm: 'DESC' }, take: 50 });
    return { naoLidas: lista.filter((n) => !n.lida).length, itens: lista };
  }

  static async marcarLidas(organizacaoId: string, usuarioId: string, id?: string) {
    if (id) {
      const n = await repo().findOne({ where: { id, organizacaoId, usuarioId } });
      if (!n) throw AppError.notFound('Notificação', id);
    }
    await repo().update(id ? { id, organizacaoId, usuarioId } : { organizacaoId, usuarioId, lida: false }, { lida: true });
  }
}
