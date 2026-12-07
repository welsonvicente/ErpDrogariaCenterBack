import { Request, Response } from 'express';
import { z } from 'zod';
import { CHAVES_CONCILIADOR } from '../models/Conciliador';
import { AuthenticatedRequest } from '../middlewares/authMiddleware';
import { ConciliadorService } from '../services/ConciliadorService';
import { ConciliadorTrierService } from '../services/ConciliadorTrierService';
import { EstoqueService } from '../services/EstoqueService';
import { PaggpixService } from '../services/PaggpixService';
import { AppError } from '../utils/AppError';

const chaveSchema = z.enum(CHAVES_CONCILIADOR, { errorMap: () => ({ message: 'Fonte inválida (trier, pagpix, cielo ou fechamento).' }) });

const salvarSessaoSchema = z.object({
  /** O estado que a tela salva. O servidor não interpreta; só exige que seja um objeto com os relatórios. */
  dados: z.record(z.unknown()).refine((d) => typeof d.files === 'object' && d.files !== null, 'Estado do conciliador sem os relatórios (files).'),
  /** Marca da versão em que a tela se baseou (null = ela ainda não conhecia nenhuma). */
  baseadoEm: z.string().nullish().transform((v) => v ?? null),
  /** Sobrescrever mesmo que outro aparelho tenha salvo depois (a pessoa escolheu manter a versão dela). */
  forcar: z.boolean().optional().default(false),
});

async function nomeDe(req: AuthenticatedRequest) {
  return (await EstoqueService.autorDe(req.usuario!.organizacaoId, req.usuario!.id)).nome;
}

/** Os cabeçalhos de nome vêm codificados (URI) porque nome de arquivo tem acento. */
function nomeDoCabecalho(req: Request): string {
  const bruto = req.header('x-nome-arquivo') ?? '';
  try {
    return decodeURIComponent(bruto).trim().slice(0, 255) || 'arquivo';
  } catch {
    return 'arquivo';
  }
}

const periodoTrierSchema = z.object({
  de: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Informe a data inicial (aaaa-mm-dd).'),
  ate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Informe a data final (aaaa-mm-dd).'),
});

const credenciaisPaggpixSchema = z.object({
  clientId: z.string().trim().max(500).optional(),
  clientSecret: z.string().trim().max(500).optional(),
});

export class ConciliadorController {
  /** Credenciais do PaggPix: só dizem SE estão configuradas (e o final do Client ID); o segredo nunca volta. */
  static async obterPaggpix(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await PaggpixService.obterConexao(req.usuario!.organizacaoId));
  }

  static async salvarPaggpix(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await PaggpixService.salvarConexao(req.usuario!.organizacaoId, credenciaisPaggpixSchema.parse(req.body)));
  }

  static async removerPaggpix(req: AuthenticatedRequest, res: Response) {
    await PaggpixService.removerConexao(req.usuario!.organizacaoId);
    res.status(204).send();
  }

  static async testarPaggpix(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await PaggpixService.testarConexao(req.usuario!.organizacaoId, credenciaisPaggpixSchema.parse(req.body ?? {})));
  }

  /** Recebimentos PIX pagos no PaggPix (API) dos dias `de`..`ate`, no formato do conciliador — no lugar de importar o relatório. */
  static async recebimentosPaggpix(req: AuthenticatedRequest, res: Response) {
    const { de, ate } = periodoTrierSchema.parse(req.query);
    res.status(200).json(await PaggpixService.recebimentos(req.usuario!.organizacaoId, de, ate));
  }

  /** Vendas do Trier (API) com PIX/cartão de cada uma, no formato do conciliador — no lugar de importar o relatório. */
  static async vendasTrier(req: AuthenticatedRequest, res: Response) {
    const { de, ate } = periodoTrierSchema.parse(req.query);
    res.status(200).json(await ConciliadorTrierService.vendas(req.usuario!.organizacaoId, de, ate));
  }

  static async obterSessao(req: AuthenticatedRequest, res: Response) {
    res.status(200).json({ sessao: await ConciliadorService.obterSessao(req.usuario!.organizacaoId) });
  }

  static async marcaDaSessao(req: AuthenticatedRequest, res: Response) {
    res.status(200).json({ marca: await ConciliadorService.marcaDaSessao(req.usuario!.organizacaoId) });
  }

  static async salvarSessao(req: AuthenticatedRequest, res: Response) {
    const { dados, baseadoEm, forcar } = salvarSessaoSchema.parse(req.body);
    res.status(200).json(await ConciliadorService.salvarSessao(req.usuario!.organizacaoId, await nomeDe(req), dados, baseadoEm, forcar));
  }

  static async removerSessao(req: AuthenticatedRequest, res: Response) {
    await ConciliadorService.removerSessao(req.usuario!.organizacaoId);
    res.status(204).send();
  }

  static async listarArquivos(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await ConciliadorService.listarArquivos(req.usuario!.organizacaoId));
  }

  /** Corpo binário (o próprio arquivo), não JSON: evita o inchaço de 33% do base64 e o limite do corpo JSON. */
  static async guardarArquivo(req: AuthenticatedRequest, res: Response) {
    const chave = chaveSchema.parse(req.params.chave);
    if (!Buffer.isBuffer(req.body)) throw new AppError('Envie o arquivo no corpo da requisição (application/octet-stream).', 415);
    const tipo = (req.header('content-type') ?? 'application/octet-stream').split(';')[0].trim().slice(0, 120);
    res.status(200).json(await ConciliadorService.guardarArquivo(req.usuario!.organizacaoId, await nomeDe(req), chave, nomeDoCabecalho(req), tipo, req.body));
  }

  static async baixarArquivo(req: AuthenticatedRequest, res: Response) {
    const arquivo = await ConciliadorService.baixarArquivo(req.usuario!.organizacaoId, chaveSchema.parse(req.params.chave));
    res.setHeader('Content-Type', arquivo.tipoConteudo);
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(arquivo.nome)}`);
    res.status(200).send(arquivo.conteudo);
  }

  static async removerArquivo(req: AuthenticatedRequest, res: Response) {
    await ConciliadorService.removerArquivos(req.usuario!.organizacaoId, chaveSchema.parse(req.params.chave));
    res.status(204).send();
  }

  static async removerTodosArquivos(req: AuthenticatedRequest, res: Response) {
    await ConciliadorService.removerArquivos(req.usuario!.organizacaoId);
    res.status(204).send();
  }
}
