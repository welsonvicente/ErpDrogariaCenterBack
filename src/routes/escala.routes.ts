import { Router } from 'express';
import { EscalaColaboradorController, EscalaGestaoController } from '../controllers/EscalaController';
import { authenticate, requireModulo } from '../middlewares/authMiddleware';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();
router.use(authenticate);

// ---- área do colaborador (qualquer usuário logado): o que é dele
router.get('/minha', asyncHandler(EscalaColaboradorController.minhaEscala));
router.get('/minhas-trocas', asyncHandler(EscalaColaboradorController.minhasTrocas));
router.post('/trocas', asyncHandler(EscalaColaboradorController.solicitar));
router.post('/trocas/:id/responder', asyncHandler(EscalaColaboradorController.responder));
router.post('/trocas/:id/cancelar', asyncHandler(EscalaColaboradorController.cancelar));
router.get('/notificacoes', asyncHandler(EscalaColaboradorController.notificacoes));
router.post('/notificacoes/lidas', asyncHandler(EscalaColaboradorController.marcarLidas));

// ---- gestão (ADMIN/GERENTE)
const gestao = Router();
gestao.use(requireModulo('ESCALAS'));
gestao.get('/config', asyncHandler(EscalaGestaoController.obterConfig));
gestao.put('/config', asyncHandler(EscalaGestaoController.salvarConfig));

gestao.get('/colaboradores', asyncHandler(EscalaGestaoController.listarColaboradores));
gestao.put('/colaboradores/:usuarioId', asyncHandler(EscalaGestaoController.salvarColaborador));

gestao.get('/ausencias', asyncHandler(EscalaGestaoController.listarAusencias));
gestao.post('/ausencias', asyncHandler(EscalaGestaoController.registrarAusencia));
gestao.delete('/ausencias/:id', asyncHandler(EscalaGestaoController.removerAusencia));

gestao.get('/modelos', asyncHandler(EscalaGestaoController.listarModelos));
gestao.post('/modelos', asyncHandler(EscalaGestaoController.criarModelo));
gestao.put('/modelos/:id', asyncHandler(EscalaGestaoController.atualizarModelo));
gestao.delete('/modelos/:id', asyncHandler(EscalaGestaoController.removerModelo));

gestao.get('/trocas', asyncHandler(EscalaGestaoController.listarTrocas));
gestao.post('/trocas/:id/decidir', asyncHandler(EscalaGestaoController.decidirTroca));
gestao.get('/relatorio', asyncHandler(EscalaGestaoController.relatorio));
gestao.get('/relatorio/exportar', asyncHandler(EscalaGestaoController.exportarRelatorio));

gestao.post('/dias-fechados', asyncHandler(EscalaGestaoController.fecharDia));
gestao.delete('/dias-fechados/:data', asyncHandler(EscalaGestaoController.reabrirDia));
gestao.get('/capacidade', asyncHandler(EscalaGestaoController.capacidade));
gestao.get('/', asyncHandler(EscalaGestaoController.listar));
gestao.post('/gerar', asyncHandler(EscalaGestaoController.gerar));
gestao.get('/:id', asyncHandler(EscalaGestaoController.detalhe));
gestao.post('/:id/regerar', asyncHandler(EscalaGestaoController.regerar));
gestao.post('/:id/remover-funcao', asyncHandler(EscalaGestaoController.removerFuncao));
gestao.put('/:id/turnos', asyncHandler(EscalaGestaoController.salvarTurno));
gestao.post('/:id/aprovar', asyncHandler(EscalaGestaoController.aprovar));
gestao.post('/:id/publicar', asyncHandler(EscalaGestaoController.publicar));
gestao.post('/:id/arquivar', asyncHandler(EscalaGestaoController.arquivar));
gestao.post('/:id/duplicar', asyncHandler(EscalaGestaoController.duplicar));
gestao.patch('/:id', asyncHandler(EscalaGestaoController.renomear));
gestao.delete('/:id', asyncHandler(EscalaGestaoController.excluir));
gestao.get('/:id/historico', asyncHandler(EscalaGestaoController.historico));
gestao.get('/:id/versoes', asyncHandler(EscalaGestaoController.versoes));
gestao.get('/:id/exportar', asyncHandler(EscalaGestaoController.exportarEscala));
gestao.get('/:id/indicadores', asyncHandler(EscalaGestaoController.indicadores));
gestao.get('/:id/comparar', asyncHandler(EscalaGestaoController.comparar));
router.use('/', gestao);

export default router;
