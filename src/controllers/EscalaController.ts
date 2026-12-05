import { Response } from 'express';
import {
  ausenciaSchema,
  ausenciasQuerySchema,
  capacidadeQuerySchema,
  diaFechadoParamSchema,
  diaFechadoSchema,
  removerFuncaoSchema,
  colaboradorEscalaSchema,
  compararQuerySchema,
  configEscalaSchema,
  decisaoTrocaSchema,
  duplicarSchema,
  exportarQuerySchema,
  gerarEscalaSchema,
  idSchema,
  listarQuerySchema,
  modeloTurnoSchema,
  periodoQuerySchema,
  publicarSchema,
  regerarEscalaSchema,
  relatorioQuerySchema,
  renomearEscalaSchema,
  respostaColegaSchema,
  trocaSchema,
  turnoSchema,
} from '../dtos/escala.dto';
import { z } from 'zod';
import { AuthenticatedRequest } from '../middlewares/authMiddleware';
import { AutorEscala, EscalaCadastroService } from '../services/EscalaCadastroService';
import { EscalaExportService } from '../services/EscalaExportService';
import { EscalaNotificacaoService } from '../services/EscalaNotificacaoService';
import { EscalaReorganizacaoService } from '../services/EscalaReorganizacaoService';
import { EscalaRelatorioService } from '../services/EscalaRelatorioService';
import { EscalaService } from '../services/EscalaService';
import { EscalaTrocaService } from '../services/EscalaTrocaService';
import { EstoqueService } from '../services/EstoqueService';

export async function autorDe(req: AuthenticatedRequest): Promise<AutorEscala> {
  const { nome, email } = await EstoqueService.autorDe(req.usuario!.organizacaoId, req.usuario!.id);
  return { id: req.usuario!.id, nome, email };
}

const org = (req: AuthenticatedRequest) => req.usuario!.organizacaoId;

/** Gestão de escalas (ADMIN/GERENTE): regras, equipe, modelos de turno, geração, edição, publicação. */
export class EscalaGestaoController {
  static async obterConfig(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaCadastroService.obterConfig(org(req)));
  }

  static async salvarConfig(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaCadastroService.salvarConfig(org(req), configEscalaSchema.parse(req.body), await autorDe(req)));
  }

  static async listarColaboradores(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaCadastroService.listarColaboradores(org(req)));
  }

  static async salvarColaborador(req: AuthenticatedRequest, res: Response) {
    const usuarioId = idSchema.parse(req.params.usuarioId);
    await EscalaCadastroService.salvarColaborador(org(req), usuarioId, colaboradorEscalaSchema.parse(req.body), await autorDe(req));
    res.status(204).send();
  }

  static async listarAusencias(req: AuthenticatedRequest, res: Response) {
    const { usuarioId } = ausenciasQuerySchema.parse(req.query);
    res.status(200).json(await EscalaReorganizacaoService.listarAusencias(org(req), usuarioId));
  }

  static async registrarAusencia(req: AuthenticatedRequest, res: Response) {
    res.status(201).json(await EscalaReorganizacaoService.registrarAusencia(org(req), ausenciaSchema.parse(req.body), await autorDe(req)));
  }

  static async removerAusencia(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaReorganizacaoService.removerAusencia(org(req), idSchema.parse(req.params.id), await autorDe(req)));
  }

  static async removerFuncao(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaReorganizacaoService.removerFuncao(org(req), idSchema.parse(req.params.id), removerFuncaoSchema.parse(req.body), await autorDe(req)));
  }

  static async listarModelos(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaCadastroService.listarModelos(org(req)));
  }

  static async criarModelo(req: AuthenticatedRequest, res: Response) {
    res.status(201).json(await EscalaCadastroService.criarModelo(org(req), modeloTurnoSchema.parse(req.body)));
  }

  static async atualizarModelo(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaCadastroService.atualizarModelo(org(req), idSchema.parse(req.params.id), modeloTurnoSchema.parse(req.body)));
  }

  static async removerModelo(req: AuthenticatedRequest, res: Response) {
    await EscalaCadastroService.removerModelo(org(req), idSchema.parse(req.params.id));
    res.status(204).send();
  }

  static async listar(req: AuthenticatedRequest, res: Response) {
    const q = listarQuerySchema.parse(req.query);
    res.status(200).json(await EscalaService.listar(org(req), { simulacao: q.simulacao === undefined ? undefined : q.simulacao === 'true', status: q.status }));
  }

  static async gerar(req: AuthenticatedRequest, res: Response) {
    res.status(201).json(await EscalaService.gerar(org(req), gerarEscalaSchema.parse(req.body), await autorDe(req)));
  }

  static async detalhe(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaService.detalhe(org(req), idSchema.parse(req.params.id)));
  }

  static async regerar(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaService.regerar(org(req), idSchema.parse(req.params.id), regerarEscalaSchema.parse(req.body ?? {}), await autorDe(req)));
  }

  static async salvarTurno(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaService.salvarTurno(org(req), idSchema.parse(req.params.id), turnoSchema.parse(req.body), await autorDe(req)));
  }

  static async aprovar(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaService.aprovar(org(req), idSchema.parse(req.params.id), await autorDe(req)));
  }

  static async publicar(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaService.publicar(org(req), idSchema.parse(req.params.id), publicarSchema.parse(req.body ?? {}), await autorDe(req)));
  }

  static async arquivar(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaService.arquivar(org(req), idSchema.parse(req.params.id), await autorDe(req)));
  }

  static async duplicar(req: AuthenticatedRequest, res: Response) {
    res.status(201).json(await EscalaService.duplicar(org(req), idSchema.parse(req.params.id), duplicarSchema.parse(req.body), await autorDe(req)));
  }

  static async renomear(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaService.renomear(org(req), idSchema.parse(req.params.id), renomearEscalaSchema.parse(req.body).nome, await autorDe(req)));
  }

  static async excluir(req: AuthenticatedRequest, res: Response) {
    await EscalaService.excluir(org(req), idSchema.parse(req.params.id), await autorDe(req));
    res.status(204).send();
  }

  static async historico(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaService.historico(org(req), idSchema.parse(req.params.id)));
  }

  static async versoes(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaService.versoes(org(req), idSchema.parse(req.params.id)));
  }

  static async listarTrocas(req: AuthenticatedRequest, res: Response) {
    const status = z.enum(['AGUARDANDO_COLEGA', 'AGUARDANDO_APROVACAO', 'APROVADA', 'RECUSADA', 'CANCELADA']).optional().parse(req.query.status);
    res.status(200).json(await EscalaTrocaService.listarGestao(org(req), status));
  }

  static async decidirTroca(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaTrocaService.decidir(org(req), idSchema.parse(req.params.id), decisaoTrocaSchema.parse(req.body), await autorDe(req)));
  }

  static async capacidade(req: AuthenticatedRequest, res: Response) {
    const { inicio, fim, modelo } = capacidadeQuerySchema.parse(req.query);
    res.status(200).json(await EscalaService.capacidade(org(req), inicio, fim, modelo));
  }

  static async fecharDia(req: AuthenticatedRequest, res: Response) {
    const { data, motivo } = diaFechadoSchema.parse(req.body);
    res.status(200).json(await EscalaReorganizacaoService.fecharDia(org(req), data, motivo ?? null, await autorDe(req)));
  }

  static async reabrirDia(req: AuthenticatedRequest, res: Response) {
    const { data } = diaFechadoParamSchema.parse(req.params);
    res.status(200).json(await EscalaReorganizacaoService.reabrirDia(org(req), data, await autorDe(req)));
  }

  static async relatorio(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaRelatorioService.gerar(org(req), relatorioQuerySchema.parse(req.query)));
  }

  static async exportarRelatorio(req: AuthenticatedRequest, res: Response) {
    const { formato } = exportarQuerySchema.parse(req.query);
    const relatorio = await EscalaRelatorioService.gerar(org(req), relatorioQuerySchema.parse(req.query));
    const nome = `relatorio-escalas-${relatorio.periodo.inicio}-a-${relatorio.periodo.fim}`;
    if (formato === 'xlsx') return enviarArquivo(res, await EscalaExportService.relatorioExcel(relatorio), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${nome}.xlsx`);
    return enviarArquivo(res, await EscalaExportService.relatorioPdf(relatorio), 'application/pdf', `${nome}.pdf`);
  }

  static async exportarEscala(req: AuthenticatedRequest, res: Response) {
    const { formato } = exportarQuerySchema.parse(req.query);
    const dados = await EscalaService.paraExportar(org(req), idSchema.parse(req.params.id));
    const nome = `escala-${dados.escala.dataInicio}-a-${dados.escala.dataFim}`;
    if (formato === 'xlsx') return enviarArquivo(res, await EscalaExportService.escalaExcel(dados), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${nome}.xlsx`);
    return enviarArquivo(res, await EscalaExportService.escalaPdf(dados), 'application/pdf', `${nome}.pdf`);
  }

  static async indicadores(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaService.indicadores(org(req), idSchema.parse(req.params.id)));
  }

  static async comparar(req: AuthenticatedRequest, res: Response) {
    const { com } = compararQuerySchema.parse(req.query);
    const [a, b] = await Promise.all([EscalaService.indicadores(org(req), idSchema.parse(req.params.id)), EscalaService.indicadores(org(req), com)]);
    res.status(200).json({ a, b });
  }
}

function enviarArquivo(res: Response, conteudo: Buffer, tipo: string, nome: string) {
  res.setHeader('Content-Type', tipo);
  res.setHeader('Content-Disposition', `attachment; filename="${nome}"`);
  res.status(200).send(conteudo);
}

/** Área do colaborador: o que é dele — a escala publicada, pedidos de troca e avisos. Qualquer usuário logado. */
export class EscalaColaboradorController {
  static async minhaEscala(req: AuthenticatedRequest, res: Response) {
    const { inicio, fim } = periodoQuerySchema.parse(req.query);
    res.status(200).json(await EscalaTrocaService.minhaEscala(org(req), req.usuario!.id, inicio, fim));
  }

  static async minhasTrocas(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaTrocaService.minhas(org(req), req.usuario!.id));
  }

  static async solicitar(req: AuthenticatedRequest, res: Response) {
    res.status(201).json(await EscalaTrocaService.solicitar(org(req), req.usuario!.id, trocaSchema.parse(req.body)));
  }

  static async responder(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaTrocaService.responderColega(org(req), req.usuario!.id, idSchema.parse(req.params.id), respostaColegaSchema.parse(req.body).aceitar));
  }

  static async cancelar(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaTrocaService.cancelar(org(req), req.usuario!.id, idSchema.parse(req.params.id)));
  }

  static async notificacoes(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await EscalaNotificacaoService.listar(org(req), req.usuario!.id));
  }

  static async marcarLidas(req: AuthenticatedRequest, res: Response) {
    const { id } = z.object({ id: idSchema.optional() }).parse(req.body ?? {});
    await EscalaNotificacaoService.marcarLidas(org(req), req.usuario!.id, id);
    res.status(204).send();
  }
}
