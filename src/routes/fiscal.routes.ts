import { NextFunction, Request, Response, Router } from 'express';
import { FiscalController } from '../controllers/FiscalController';
import { authenticate, requireAdmin, requireModulo } from '../middlewares/authMiddleware';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();

// Ciência e confirmação: gerência. Desconhecimento e "operação não realizada" contestam a nota: só ADMIN.
const adminParaContestar = (req: Request, res: Response, next: NextFunction) => {
  const tipo = (req.body as { tipo?: string } | undefined)?.tipo;
  if (tipo === 'DESCONHECIMENTO' || tipo === 'NAO_REALIZADA') return requireAdmin(req, res, next);
  return next();
};

// Notas fiscais de fornecedores são dado financeiro da gestão: ADMIN/GERENTE. Certificado e configuração: só ADMIN.
router.use(authenticate, requireModulo('FISCAL'));

router.get('/painel', asyncHandler(FiscalController.painel));
router.get('/diagnostico', asyncHandler(FiscalController.diagnostico));

router.get('/configuracao', asyncHandler(FiscalController.obterConfiguracao));
router.put('/configuracao', requireAdmin, asyncHandler(FiscalController.salvarConfiguracao));
router.put('/configuracao/envio-xml', requireAdmin, asyncHandler(FiscalController.salvarEnvioXml));

router.get('/certificado', asyncHandler(FiscalController.statusCertificado));
router.put('/certificado', requireAdmin, asyncHandler(FiscalController.enviarCertificado));
router.delete('/certificado', requireAdmin, asyncHandler(FiscalController.removerCertificado));

router.post('/consultas/executar', asyncHandler(FiscalController.consultarAgora));
router.get('/consultas', asyncHandler(FiscalController.consultas));

router.get('/notas', asyncHandler(FiscalController.listarNotas));
router.post('/notas/marcar-lidas', asyncHandler(FiscalController.marcarTodasLidas));
router.get('/notas/:id', asyncHandler(FiscalController.obterNota));
router.patch('/notas/:id', asyncHandler(FiscalController.atualizarNota));
router.post('/notas/:id/manifestacoes', adminParaContestar, asyncHandler(FiscalController.manifestar));
router.get('/notas/:id/xml', asyncHandler(FiscalController.baixarXml));
router.get('/notas/:id/danfe', asyncHandler(FiscalController.baixarDanfe));
router.post('/notas/:id/enviar-trier', asyncHandler(FiscalController.enviarAoTrier));
router.post('/notas/:id/reenviar-email', asyncHandler(FiscalController.reenviarEmailDaNota));

router.get('/fornecedores', asyncHandler(FiscalController.fornecedores));

router.get('/emails', asyncHandler(FiscalController.emails));
router.post('/envios/enviar-agora', asyncHandler(FiscalController.enviarXmlAgora));
router.get('/envios', asyncHandler(FiscalController.listarEnvios));
router.get('/envios/:id', asyncHandler(FiscalController.obterEnvio));
router.post('/emails/reenviar-falhos', asyncHandler(FiscalController.reenviarFalhos));

export default router;
