import { NextFunction, Request, Response } from 'express';
import rateLimit, { MemoryStore } from 'express-rate-limit';
import { PontoAdminService } from '../services/PontoAdminService';
import { TerminalAutenticado } from '../services/PontoBatidaService';
import { AppError } from '../utils/AppError';
import { asyncHandler } from '../utils/asyncHandler';

export interface TerminalRequest extends Request {
  terminal?: TerminalAutenticado;
}

/**
 * Identifica o aparelho da loja pelo token que o gestor gerou ao autorizá-lo (cabeçalho `x-terminal-token`).
 * Sem token válido e ativo, nada de ponto — por isso ter o endereço da tela não basta para bater ponto.
 */
export const autenticarTerminal = asyncHandler(async (req: TerminalRequest, _res: Response, next: NextFunction) => {
  const token = req.header('x-terminal-token');
  if (!token) throw AppError.unauthorized('Este aparelho não está autorizado a registrar ponto.');
  const terminal = await PontoAdminService.terminalPorToken(token);
  if (!terminal) throw AppError.unauthorized('Este aparelho não está autorizado (ou foi desativado pelo gestor).');
  req.terminal = { id: terminal.id, organizacaoId: terminal.organizacaoId, nome: terminal.nome };
  next();
});

const store = new MemoryStore();

/** Freio por aparelho: a tela do ponto faz poucas chamadas por pessoa; muito mais que isso é script. */
export const pontoTerminalRateLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  limit: 200,
  standardHeaders: true,
  legacyHeaders: false,
  store,
  keyGenerator: (req) => (req.header('x-terminal-token') ?? 'sem-token').slice(0, 16),
  message: { message: 'Muitas tentativas seguidas neste aparelho. Aguarde alguns minutos.' },
});

/** Só para testes. */
export async function _resetPontoRateLimit() {
  await store.resetAll();
}
