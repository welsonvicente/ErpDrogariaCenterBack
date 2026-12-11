import { Router } from 'express';
import { EstoqueController } from '../controllers/EstoqueController';
import { EstoqueTrierController } from '../controllers/EstoqueTrierController';
import { authenticate, requireModulo } from '../middlewares/authMiddleware';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

// Inteligência de estoque lida com custo e capital investido — dado financeiro,
// então o módulo inteiro é restrito a ADMIN/GERENTE (como o dashboard de gastos).
router.use(authenticate);

// A tela Preço de venda busca os produtos do Trier por aqui: quem tem só essa ferramenta também precisa entrar.
// Vem antes do guard de Estoque parado, que barraria quem não tem essa outra ferramenta.
router.post('/trier/preco-venda', requireModulo('PRECO_VENDA', 'ESTOQUE'), asyncHandler(EstoqueTrierController.buscarListaPreco));
router.get('/trier/preco-venda', requireModulo('PRECO_VENDA', 'ESTOQUE'), asyncHandler(EstoqueTrierController.andamentoListaPreco));
router.get('/trier/preco-venda/lista', requireModulo('PRECO_VENDA', 'ESTOQUE'), asyncHandler(EstoqueTrierController.listaPreco));

router.use(requireModulo('ESTOQUE'));

router.get('/', asyncHandler(EstoqueController.painel));

// Conexão com a API do Trier: o token é cifrado no banco e nunca devolvido. "sincronizar" roda em segundo plano (202).
router.get('/trier', asyncHandler(EstoqueTrierController.obter));
router.put('/trier', asyncHandler(EstoqueTrierController.salvar));
router.delete('/trier', asyncHandler(EstoqueTrierController.remover));
router.post('/trier/testar', asyncHandler(EstoqueTrierController.testar));
router.post('/trier/sincronizar', asyncHandler(EstoqueTrierController.sincronizar));
router.post('/importacoes', asyncHandler(EstoqueController.importar));
router.post('/importacoes/:id/restaurar', asyncHandler(EstoqueController.restaurar));
router.get('/importacoes/:id/arquivo', asyncHandler(EstoqueController.baixarArquivo));
// "/lote" precisa vir antes de "/:id", senão "lote" seria lido como um id.
router.patch('/produtos/lote', asyncHandler(EstoqueController.atualizarLote));
router.patch('/produtos/:id', asyncHandler(EstoqueController.atualizarProduto));
router.get('/historico', asyncHandler(EstoqueController.historico));
router.put('/config', asyncHandler(EstoqueController.salvarConfig));

export default router;
