import { Response } from 'express';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import {
  ajusteSchema,
  baterSchema,
  colaboradorPontoSchema,
  configPontoSchema,
  confirmarDigitalSchema,
  espelhoQuerySchema,
  idSchema,
  iniciarBatidaSchema,
  rostoSchema,
  terminalSchema,
} from '../dtos/ponto.dto';
import { AuthenticatedRequest } from '../middlewares/authMiddleware';
import { TerminalRequest } from '../middlewares/terminalMiddleware';
import { EstoqueService } from '../services/EstoqueService';
import { PontoAdminService } from '../services/PontoAdminService';
import { PontoBatidaService } from '../services/PontoBatidaService';
import { PontoRegistroService } from '../services/PontoRegistroService';
import { z } from 'zod';

/** O Origin que o navegador mandou — o WebAuthn amarra a digital ao site, então ele é conferido (ver webauthnDaOrigem). */
const origemDe = (req: { header(nome: string): string | undefined }) => req.header('origin');

async function autorDe(req: AuthenticatedRequest) {
  const { nome } = await EstoqueService.autorDe(req.usuario!.organizacaoId, req.usuario!.id);
  return { id: req.usuario!.id, nome };
}

/** Gestão do ponto (ADMIN/GERENTE): configuração, cadastro de biometria, aparelhos, espelho e ajustes. */
export class PontoGestaoController {
  static async obterConfig(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await PontoAdminService.obterConfig(req.usuario!.organizacaoId));
  }

  static async salvarConfig(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await PontoAdminService.salvarConfig(req.usuario!.organizacaoId, configPontoSchema.parse(req.body)));
  }

  static async listarColaboradores(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await PontoAdminService.listarColaboradores(req.usuario!.organizacaoId));
  }

  static async configurarColaborador(req: AuthenticatedRequest, res: Response) {
    const usuarioId = idSchema.parse(req.params.usuarioId);
    const dados = colaboradorPontoSchema.parse(req.body);
    await PontoAdminService.configurarColaborador(req.usuario!.organizacaoId, usuarioId, dados, await autorDe(req));
    res.status(204).send();
  }

  static async cadastrarRosto(req: AuthenticatedRequest, res: Response) {
    const usuarioId = idSchema.parse(req.params.usuarioId);
    await PontoAdminService.cadastrarRosto(req.usuario!.organizacaoId, usuarioId, rostoSchema.parse(req.body).amostras);
    res.status(204).send();
  }

  static async iniciarDigital(req: AuthenticatedRequest, res: Response) {
    const usuarioId = idSchema.parse(req.params.usuarioId);
    res.status(200).json(await PontoAdminService.iniciarCadastroDigital(req.usuario!.organizacaoId, usuarioId, origemDe(req)));
  }

  static async confirmarDigital(req: AuthenticatedRequest, res: Response) {
    const usuarioId = idSchema.parse(req.params.usuarioId);
    const { desafioId, resposta } = confirmarDigitalSchema.parse(req.body);
    await PontoAdminService.confirmarCadastroDigital(req.usuario!.organizacaoId, usuarioId, desafioId, resposta as unknown as RegistrationResponseJSON, origemDe(req));
    res.status(204).send();
  }

  static async removerBiometria(req: AuthenticatedRequest, res: Response) {
    await PontoAdminService.removerBiometria(req.usuario!.organizacaoId, idSchema.parse(req.params.usuarioId));
    res.status(204).send();
  }

  static async listarTerminais(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await PontoAdminService.listarTerminais(req.usuario!.organizacaoId));
  }

  static async criarTerminal(req: AuthenticatedRequest, res: Response) {
    const { nome } = terminalSchema.parse(req.body);
    res.status(201).json(await PontoAdminService.criarTerminal(req.usuario!.organizacaoId, nome, await autorDe(req)));
  }

  static async alterarTerminal(req: AuthenticatedRequest, res: Response) {
    const { ativo } = z.object({ ativo: z.boolean() }).parse(req.body);
    await PontoAdminService.alterarTerminal(req.usuario!.organizacaoId, idSchema.parse(req.params.id), ativo);
    res.status(204).send();
  }

  static async hoje(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await PontoRegistroService.hoje(req.usuario!.organizacaoId));
  }

  static async espelho(req: AuthenticatedRequest, res: Response) {
    const { usuarioId, mes } = espelhoQuerySchema.parse(req.query);
    res.status(200).json(await PontoRegistroService.espelho(req.usuario!.organizacaoId, usuarioId, mes));
  }

  static async ajustar(req: AuthenticatedRequest, res: Response) {
    res.status(201).json(await PontoRegistroService.ajustar(req.usuario!.organizacaoId, ajusteSchema.parse(req.body), await autorDe(req)));
  }

  static async foto(req: AuthenticatedRequest, res: Response) {
    const foto = await PontoRegistroService.foto(req.usuario!.organizacaoId, idSchema.parse(req.params.id));
    res.setHeader('Content-Type', 'image/jpeg');
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.status(200).send(foto);
  }
}

/** O que o aparelho da loja usa — autenticado pelo token do aparelho, não por login. */
export class PontoTerminalController {
  static async situacao(req: TerminalRequest, res: Response) {
    res.status(200).json(await PontoBatidaService.listarParaTerminal(req.terminal!));
  }

  static async iniciar(req: TerminalRequest, res: Response) {
    const { usuarioId } = iniciarBatidaSchema.parse(req.body);
    res.status(200).json(await PontoBatidaService.iniciar(req.terminal!, usuarioId, origemDe(req)));
  }

  static async bater(req: TerminalRequest, res: Response) {
    res.status(201).json(await PontoBatidaService.bater(req.terminal!, baterSchema.parse(req.body), origemDe(req)));
  }
}
