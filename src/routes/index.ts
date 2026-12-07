import { Router } from 'express';
import armazenamentoAppRoutes from './armazenamentoApp.routes';
import auditoriaRoutes from './auditoria.routes';
import authRoutes from './auth.routes';
import cartazRoutes from './cartaz.routes';
import categoriaRoutes from './categoria.routes';
import conciliadorRoutes from './conciliador.routes';
import criticaPedidoRoutes from './criticaPedido.routes';
import despesaRoutes from './despesa.routes';
import escalaRoutes from './escala.routes';
import estoqueRoutes from './estoque.routes';
import fiscalRoutes from './fiscal.routes';
import organizacaoRoutes from './organizacao.routes';
import perfilRoutes from './perfil.routes';
import pontoRoutes from './ponto.routes';
import registroRoutes from './registro.routes';
import usuarioRoutes from './usuario.routes';

const router = Router();

router.get('/health', (_req, res) => res.status(200).json({ status: 'ok', timestamp: new Date().toISOString() }));

router.use('/auth', authRoutes);
router.use('/registro', registroRoutes);
router.use('/usuarios', usuarioRoutes);
router.use('/categorias', categoriaRoutes);
router.use('/despesas', despesaRoutes);
router.use('/estoque', estoqueRoutes);
router.use('/fiscal', fiscalRoutes);
router.use('/criticas-pedido', criticaPedidoRoutes);
router.use('/conciliador', conciliadorRoutes);
router.use('/perfil', perfilRoutes);
router.use('/ponto', pontoRoutes);
router.use('/escalas', escalaRoutes);
router.use('/organizacao', organizacaoRoutes);
router.use('/cartazes', cartazRoutes);
router.use('/armazenamento', armazenamentoAppRoutes);
router.use('/auditoria', auditoriaRoutes);

export default router;
