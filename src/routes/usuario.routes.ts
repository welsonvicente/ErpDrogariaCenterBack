import { Router } from 'express';
import { UsuarioController } from '../controllers/UsuarioController';
import { authenticate, requireAdmin, requireModulo } from '../middlewares/authMiddleware';
import { asyncHandler } from '../utils/asyncHandler';
import { CHAVES_MODULOS } from '../utils/permissoes';

const router = Router();

// Lista enxuta aberta a qualquer autenticado (funcionário escolhe um colega
// num seletor, ex.: "quem recebeu a diária") — precisa vir antes do
// `router.use` abaixo, que restringe todo o resto a ADMIN/GERENTE.
router.get('/colegas', authenticate, asyncHandler(UsuarioController.listColegas));

// A lista de pessoas alimenta filtros de várias ferramentas (ex.: o dashboard de Gastos filtra por funcionário), então
// quem tem QUALQUER ferramenta lê. Sem a ferramenta Funcionários, vem a versão enxuta (ver UsuarioController.list).
router.get('/', authenticate, requireModulo(...CHAVES_MODULOS), asyncHandler(UsuarioController.list));

// Gestão de funcionários é restrita a quem tem a ferramenta Funcionários liberada (ADMIN sempre tem).
router.use(authenticate, requireModulo('FUNCIONARIOS'));

router.get('/:id', asyncHandler(UsuarioController.getById));
router.post('/', asyncHandler(UsuarioController.create));
router.put('/:id', asyncHandler(UsuarioController.update));
// Quais ferramentas cada pessoa abre: decisão do dono da conta.
router.put('/:id/permissoes', requireAdmin, asyncHandler(UsuarioController.definirPermissoes));
router.patch('/:id/ativar', asyncHandler(UsuarioController.activate));
router.delete('/:id/permanente', asyncHandler(UsuarioController.remove));
router.delete('/:id', asyncHandler(UsuarioController.deactivate));

export default router;
