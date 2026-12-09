import { Response } from 'express';
import { AuthenticatedRequest } from '../middlewares/authMiddleware';
import { atualizarNotaFiscalSchema, enviarCertificadoSchema, listarNotasFiscaisSchema, manifestarNotaSchema, salvarConfiguracaoFiscalSchema, salvarEnvioXmlSchema } from '../dtos/fiscal.dto';
import { AppError } from '../utils/AppError';
import { FiscalEnvioXmlService } from '../services/FiscalEnvioXmlService';
import { autorDe, FiscalConfigService } from '../services/FiscalConfigService';
import { FiscalDistribuicaoService } from '../services/FiscalDistribuicaoService';
import { FiscalEmailService } from '../services/FiscalEmailService';
import { FiscalManifestacaoService } from '../services/FiscalManifestacaoService';
import { FiscalNotaService } from '../services/FiscalNotaService';

const org = (req: AuthenticatedRequest) => req.usuario!.organizacaoId;

export class FiscalController {
  static async painel(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await FiscalNotaService.painel(org(req)));
  }

  static async diagnostico(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await FiscalNotaService.diagnostico(org(req)));
  }

  // ---- configuração e certificado (somente ADMIN: ver as rotas)
  static async obterConfiguracao(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await FiscalConfigService.obter(org(req)));
  }

  static async salvarConfiguracao(req: AuthenticatedRequest, res: Response) {
    const dados = salvarConfiguracaoFiscalSchema.parse(req.body);
    res.status(200).json(await FiscalConfigService.salvar(org(req), dados, await autorDe(req.usuario!.id)));
  }

  /** Modo de envio dos XML (imediato ou em lote), horário do lote e destinatários. Só ADMIN (ver as rotas). */
  static async salvarEnvioXml(req: AuthenticatedRequest, res: Response) {
    const dados = salvarEnvioXmlSchema.parse(req.body);
    res.status(200).json(await FiscalConfigService.salvarEnvioXml(org(req), dados, await autorDe(req.usuario!.id)));
  }

  static async statusCertificado(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await FiscalConfigService.statusCertificado(org(req)));
  }

  static async enviarCertificado(req: AuthenticatedRequest, res: Response) {
    const dados = enviarCertificadoSchema.parse(req.body);
    res.status(200).json(await FiscalConfigService.enviarCertificado(org(req), dados.arquivoBase64, dados.senha, await autorDe(req.usuario!.id)));
  }

  static async removerCertificado(req: AuthenticatedRequest, res: Response) {
    await FiscalConfigService.removerCertificado(org(req), await autorDe(req.usuario!.id));
    res.status(204).send();
  }

  // ---- consultas
  static async consultarAgora(req: AuthenticatedRequest, res: Response) {
    const resultado = await FiscalDistribuicaoService.executar(org(req), 'MANUAL');
    // tenta mandar os e-mails das notas que acabaram de chegar; falha aqui não derruba a resposta
    await FiscalEmailService.processarFila(org(req)).catch(() => undefined);
    res.status(200).json(resultado);
  }

  static async consultas(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await FiscalNotaService.consultas(org(req)));
  }

  // ---- notas
  static async listarNotas(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await FiscalNotaService.listar(org(req), listarNotasFiscaisSchema.parse(req.query)));
  }

  static async obterNota(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await FiscalNotaService.obter(org(req), String(req.params.id)));
  }

  static async atualizarNota(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await FiscalNotaService.atualizar(org(req), String(req.params.id), atualizarNotaFiscalSchema.parse(req.body)));
  }

  static async manifestar(req: AuthenticatedRequest, res: Response) {
    const dados = manifestarNotaSchema.parse(req.body);
    const autor = await autorDe(req.usuario!.id);
    const resultado = await FiscalManifestacaoService.manifestar(org(req), String(req.params.id), dados.tipo, dados.justificativa, autor);
    res.status(200).json({ resultado, nota: await FiscalNotaService.obter(org(req), String(req.params.id)) });
  }

  static async marcarTodasLidas(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await FiscalNotaService.marcarTodasComoLidas(org(req)));
  }

  static async baixarXml(req: AuthenticatedRequest, res: Response) {
    const { nome, conteudo } = await FiscalNotaService.xml(org(req), String(req.params.id));
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${nome}"`);
    res.status(200).send(conteudo);
  }

  static async baixarDanfe(req: AuthenticatedRequest, res: Response) {
    const { nome, pdf } = await FiscalNotaService.danfe(org(req), String(req.params.id));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${nome}"`);
    res.status(200).send(pdf);
  }

  static async fornecedores(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await FiscalNotaService.fornecedores(org(req)));
  }

  // ---- e-mails
  static async emails(req: AuthenticatedRequest, res: Response) {
    const situacao = typeof req.query.situacao === 'string' ? req.query.situacao : undefined;
    res.status(200).json(await FiscalNotaService.emails(org(req), situacao));
  }

  static async reenviarEmailDaNota(req: AuthenticatedRequest, res: Response) {
    await FiscalEmailService.solicitarReenvio(org(req), String(req.params.id));
    const fila = await FiscalEmailService.processarFila(org(req)).catch(() => undefined);
    res.status(202).json({ fila });
  }

  static async enviarAoTrier(req: AuthenticatedRequest, res: Response) {
    await FiscalEmailService.solicitarEnvioTrier(org(req), String(req.params.id));
    const fila = await FiscalEmailService.processarFila(org(req)).catch(() => undefined);
    res.status(202).json({ fila });
  }

  /** "Enviar XML agora": reúne todos os XML pendentes em um e-mail só. Não mexe no horário do próximo lote automático. */
  static async enviarXmlAgora(req: AuthenticatedRequest, res: Response) {
    const resultado = await FiscalEnvioXmlService.executar(org(req), 'MANUAL');
    if (resultado.motivo === 'EM_EXECUCAO') throw new AppError(resultado.mensagem, 409);
    res.status(200).json(resultado);
  }

  static async listarEnvios(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await FiscalEnvioXmlService.listarEnvios(org(req)));
  }

  static async obterEnvio(req: AuthenticatedRequest, res: Response) {
    res.status(200).json(await FiscalEnvioXmlService.obterEnvio(org(req), String(req.params.id)));
  }

  static async reenviarFalhos(req: AuthenticatedRequest, res: Response) {
    const reenfileirados = await FiscalEmailService.reenviarFalhos(org(req));
    const fila = await FiscalEmailService.processarFila(org(req)).catch(() => undefined);
    res.status(202).json({ reenfileirados, fila });
  }
}
