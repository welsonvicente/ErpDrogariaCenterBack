import express, { Router } from 'express';
import { ConciliadorController } from '../controllers/ConciliadorController';
import { authenticate, requireModulo } from '../middlewares/authMiddleware';
import { LIMITE_ARQUIVO_BYTES } from '../services/ConciliadorService';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

// Vendas, recebimentos e fechamento de caixa são dado financeiro da gestão: só ADMIN/GERENTE.
router.use(authenticate, requireModulo('CONCILIADOR'));

// Vendas direto do Trier (API de integração), sem importar o relatório. Usa a conexão configurada em Estoque parado.
router.get('/trier/vendas', asyncHandler(ConciliadorController.vendasTrier));

// PaggPix: credenciais cifradas no banco (nunca devolvidas) e recebimentos PIX direto da API, sem importar o relatório.
router.get('/paggpix', asyncHandler(ConciliadorController.obterPaggpix));
router.put('/paggpix', asyncHandler(ConciliadorController.salvarPaggpix));
router.delete('/paggpix', asyncHandler(ConciliadorController.removerPaggpix));
router.post('/paggpix/testar', asyncHandler(ConciliadorController.testarPaggpix));
router.get('/paggpix/recebimentos', asyncHandler(ConciliadorController.recebimentosPaggpix));

// Cielo (API EXTC / Extrato Eletrônico): certificado mTLS, Client ID/Secret e chave HMAC cifrados no banco (nunca devolvidos).
router.get('/cielo', asyncHandler(ConciliadorController.obterCielo));
router.put('/cielo', asyncHandler(ConciliadorController.salvarCielo));
router.delete('/cielo', asyncHandler(ConciliadorController.removerCielo));
router.post('/cielo/testar', asyncHandler(ConciliadorController.testarCielo));
router.get('/cielo/arquivos/resumo', asyncHandler(ConciliadorController.resumoArquivosCielo));
router.get('/cielo/vendas', asyncHandler(ConciliadorController.vendasCielo));

router.get('/sessao', asyncHandler(ConciliadorController.obterSessao));
router.get('/sessao/marca', asyncHandler(ConciliadorController.marcaDaSessao));
router.put('/sessao', asyncHandler(ConciliadorController.salvarSessao));
router.delete('/sessao', asyncHandler(ConciliadorController.removerSessao));

router.get('/arquivos', asyncHandler(ConciliadorController.listarArquivos));
// O arquivo vai cru no corpo (qualquer content-type que não seja JSON), até o limite do serviço.
router.put('/arquivos/:chave', express.raw({ type: () => true, limit: LIMITE_ARQUIVO_BYTES }), asyncHandler(ConciliadorController.guardarArquivo));
router.get('/arquivos/:chave', asyncHandler(ConciliadorController.baixarArquivo));
router.delete('/arquivos/:chave', asyncHandler(ConciliadorController.removerArquivo));
router.delete('/arquivos', asyncHandler(ConciliadorController.removerTodosArquivos));

export default router;
