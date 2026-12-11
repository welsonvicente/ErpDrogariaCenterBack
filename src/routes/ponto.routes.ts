import { Router } from 'express';
import { PontoGestaoController, PontoTerminalController } from '../controllers/PontoController';
import { authenticate, requireModulo } from '../middlewares/authMiddleware';
import { autenticarTerminal, pontoTerminalRateLimiter } from '../middlewares/terminalMiddleware';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

// ---- aparelho da loja (token do aparelho): a tela onde a equipe bate o ponto
const terminal = Router();
terminal.use(pontoTerminalRateLimiter, autenticarTerminal);
terminal.get('/situacao', asyncHandler(PontoTerminalController.situacao));
terminal.post('/iniciar', asyncHandler(PontoTerminalController.iniciar));
terminal.post('/bater', asyncHandler(PontoTerminalController.bater));
router.use('/terminal', terminal);

// ---- gestão (ADMIN/GERENTE)
const gestao = Router();
gestao.use(authenticate, requireModulo('PONTO'));
gestao.get('/config', asyncHandler(PontoGestaoController.obterConfig));
gestao.put('/config', asyncHandler(PontoGestaoController.salvarConfig));

gestao.get('/colaboradores', asyncHandler(PontoGestaoController.listarColaboradores));
gestao.put('/colaboradores/:usuarioId', asyncHandler(PontoGestaoController.configurarColaborador));
gestao.post('/colaboradores/:usuarioId/rosto', asyncHandler(PontoGestaoController.cadastrarRosto));
gestao.post('/colaboradores/:usuarioId/digital/iniciar', asyncHandler(PontoGestaoController.iniciarDigital));
gestao.post('/colaboradores/:usuarioId/digital/confirmar', asyncHandler(PontoGestaoController.confirmarDigital));
gestao.delete('/colaboradores/:usuarioId/biometria', asyncHandler(PontoGestaoController.removerBiometria));

gestao.get('/terminais', asyncHandler(PontoGestaoController.listarTerminais));
gestao.post('/terminais', asyncHandler(PontoGestaoController.criarTerminal));
gestao.patch('/terminais/:id', asyncHandler(PontoGestaoController.alterarTerminal));

gestao.get('/hoje', asyncHandler(PontoGestaoController.hoje));
gestao.get('/espelho', asyncHandler(PontoGestaoController.espelho));
gestao.post('/ajustes', asyncHandler(PontoGestaoController.ajustar));
gestao.get('/registros/:id/foto', asyncHandler(PontoGestaoController.foto));
router.use('/', gestao);

export default router;
