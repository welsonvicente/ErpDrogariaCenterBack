import { Router } from 'express';
import { CategoriaController } from '../controllers/CategoriaController';
import { authenticate, requireModulo } from '../middlewares/authMiddleware';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

// Qualquer usuário autenticado da organização pode consultar (funcionário precisa
// da lista para escolher a categoria ao lançar um gasto).
router.get('/', authenticate, asyncHandler(CategoriaController.list));
router.get('/:id', authenticate, asyncHandler(CategoriaController.getById));

// Gerenciar categorias é restrito a ADMIN/GERENTE.
router.post('/', authenticate, requireModulo('GASTOS'), asyncHandler(CategoriaController.create));
router.put('/:id', authenticate, requireModulo('GASTOS'), asyncHandler(CategoriaController.update));
router.patch('/:id/ativar', authenticate, requireModulo('GASTOS'), asyncHandler(CategoriaController.activate));
router.delete('/:id/permanente', authenticate, requireModulo('GASTOS'), asyncHandler(CategoriaController.remove));
router.delete('/:id', authenticate, requireModulo('GASTOS'), asyncHandler(CategoriaController.deactivate));

export default router;
