import { Response } from 'express';
import { AuthenticatedRequest } from '../middlewares/authMiddleware';
import { buscarListaPrecoSchema, salvarConexaoTrierSchema, testarConexaoTrierSchema } from '../dtos/trier.dto';
import { EstoqueTrierService } from '../services/EstoqueTrierService';
import { PrecoVendaTrierService } from '../services/PrecoVendaTrierService';

export class EstoqueTrierController {
  /** Configuração + estado da sincronização (a tela consulta isto de tempos em tempos enquanto roda). O token nunca sai daqui. */
  static async obter(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EstoqueTrierService.obterConexao(req.usuario!.organizacaoId));
  }

  static async salvar(req: AuthenticatedRequest, res: Response) {
    const dados = salvarConexaoTrierSchema.parse(req.body);
    res.status(200).json(await EstoqueTrierService.salvarConexao(req.usuario!.organizacaoId, dados));
  }

  static async remover(req: AuthenticatedRequest, res: Response) {
    await EstoqueTrierService.removerConexao(req.usuario!.organizacaoId);
    res.status(204).send();
  }

  static async testar(req: AuthenticatedRequest, res: Response) {
    const dados = testarConexaoTrierSchema.parse(req.body ?? {});
    res.status(200).json(await EstoqueTrierService.testarConexao(req.usuario!.organizacaoId, dados));
  }

  static async sincronizar(req: AuthenticatedRequest, res: Response) {
    const estado = await EstoqueTrierService.iniciarSincronizacao(req.usuario!.organizacaoId, req.usuario!.id);
    res.status(202).json(estado);
  }

  /** Tela Preço de venda: começa a buscar os produtos no Trier em segundo plano (202). */
  static async buscarListaPreco(req: AuthenticatedRequest, res: Response) {
    const { diasVendas } = buscarListaPrecoSchema.parse(req.body ?? {});
    res.status(202).json(await PrecoVendaTrierService.iniciar(req.usuario!.organizacaoId, diasVendas));
  }

  static async andamentoListaPreco(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(PrecoVendaTrierService.estado(req.usuario!.organizacaoId));
  }

  static async listaPreco(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(PrecoVendaTrierService.lista(req.usuario!.organizacaoId));
  }
}
