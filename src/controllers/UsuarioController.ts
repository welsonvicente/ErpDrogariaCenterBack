import { Response } from 'express';
import { AuthenticatedRequest } from '../middlewares/authMiddleware';
import { PerfilUsuario } from '../models/Usuario';
import { atualizarFuncionarioSchema, criarFuncionarioSchema, definirPermissoesSchema } from '../dtos/usuario.dto';
import { UsuarioService } from '../services/UsuarioService';

/** Gestão de funcionários — todas as rotas exigem gerente autenticado (ver routes/usuario.routes.ts). */
export class UsuarioController {
  /** Só o ADMIN mexe em contas de gestão — ver UsuarioService.assertPodeGerenciar. */
  private static ehAdmin(req: AuthenticatedRequest) {
    return req.usuario!.perfil === PerfilUsuario.ADMIN;
  }

  static async list(req: AuthenticatedRequest, res: Response) {
    const incluirInativos = req.query.incluirInativos === 'true';
    const funcionarios = await UsuarioService.list(req.usuario!.organizacaoId, incluirInativos);
    // Sem a ferramenta Funcionários a pessoa só precisa saber QUEM existe (filtros): nada de código de login nem de permissões.
    if (!req.usuario!.modulos?.includes('FUNCIONARIOS')) {
      res.status(200).json(funcionarios.map(({ id, nome, icone, perfil, ativo }) => ({ id, nome, icone, perfil, ativo })));
      return;
    }
    res.status(200).json(funcionarios);
  }

  /** Lista enxuta (id/nome/ícone), aberta a qualquer autenticado — ver rota /colegas e UsuarioService.listColegas. */
  static async listColegas(req: AuthenticatedRequest, res: Response) {
    const colegas = await UsuarioService.listColegas(req.usuario!.organizacaoId);
    res.status(200).json(colegas);
  }

  static async getById(req: AuthenticatedRequest, res: Response) {
    const funcionario = await UsuarioService.getById(req.usuario!.organizacaoId, req.params.id);
    res.status(200).json(funcionario);
  }

  static async create(req: AuthenticatedRequest, res: Response) {
    const data = criarFuncionarioSchema.parse(req.body);
    const funcionario = await UsuarioService.create(req.usuario!.organizacaoId, data);
    res.status(201).json(funcionario);
  }

  static async update(req: AuthenticatedRequest, res: Response) {
    const data = atualizarFuncionarioSchema.parse(req.body);
    const funcionario = await UsuarioService.update(req.usuario!.organizacaoId, req.params.id, req.usuario!.id, data, UsuarioController.ehAdmin(req), req.usuario!.modulos ?? []);
    res.status(200).json(funcionario);
  }

  /** Só o ADMIN (a rota já barra): define as ferramentas liberadas de uma pessoa. */
  static async definirPermissoes(req: AuthenticatedRequest, res: Response) {
    const { modulos } = definirPermissoesSchema.parse(req.body);
    res.status(200).json(await UsuarioService.definirPermissoes(req.usuario!.organizacaoId, req.params.id, req.usuario!.id, modulos));
  }

  static async deactivate(req: AuthenticatedRequest, res: Response) {
    await UsuarioService.deactivate(req.usuario!.organizacaoId, req.params.id, UsuarioController.ehAdmin(req), req.usuario!.modulos ?? []);
    res.status(204).send();
  }

  static async activate(req: AuthenticatedRequest, res: Response) {
    const funcionario = await UsuarioService.activate(req.usuario!.organizacaoId, req.params.id, UsuarioController.ehAdmin(req), req.usuario!.modulos ?? []);
    res.status(200).json(funcionario);
  }

  static async remove(req: AuthenticatedRequest, res: Response) {
    await UsuarioService.remove(req.usuario!.organizacaoId, req.params.id, UsuarioController.ehAdmin(req), req.usuario!.modulos ?? []);
    res.status(204).send();
  }
}
