import { z } from 'zod';
import { MetodoPonto, TipoBatida } from '../models/Ponto';
import { TAMANHO_DESCRITOR } from '../utils/ponto';

export const idSchema = z.string().uuid('Id inválido.');

/** O rosto lido pelo navegador: 128 números. */
export const descritorSchema = z.array(z.number().finite()).length(TAMANHO_DESCRITOR, 'Rosto em formato inválido.');

const fusoValido = (fuso: string) => {
  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone: fuso });
    return true;
  } catch {
    return false;
  }
};

export const configPontoSchema = z
  .object({
    exigirFoto: z.boolean(),
    exigirProvaDeVida: z.boolean(),
    exigirLocal: z.boolean(),
    latitude: z.number().min(-90).max(90).nullable(),
    longitude: z.number().min(-180).max(180).nullable(),
    raioMetros: z.number().int().min(20).max(5000),
    /** Mais baixo = mais exigente. 0,5 é o ponto de partida; abaixo de 0,35 começa a recusar a própria pessoa. */
    limiteRosto: z.number().min(0.35).max(0.65),
    intervaloMinimoSegundos: z.number().int().min(0).max(3600),
    fusoHorario: z.string().trim().min(3).max(60).refine(fusoValido, 'Fuso horário desconhecido.'),
  })
  .refine((c) => !c.exigirLocal || (c.latitude !== null && c.longitude !== null), {
    message: 'Para exigir a localização, informe o ponto da loja.',
    path: ['latitude'],
  });
export type ConfigPontoDTO = z.infer<typeof configPontoSchema>;

export const colaboradorPontoSchema = z.object({
  metodo: z.nativeEnum(MetodoPonto),
  ativo: z.boolean(),
  /** true = a pessoa autorizou o uso da biometria; false = revogou (a biometria cadastrada é apagada). */
  consentimento: z.boolean().optional(),
});
export type ColaboradorPontoDTO = z.infer<typeof colaboradorPontoSchema>;

export const rostoSchema = z.object({ amostras: z.array(descritorSchema).min(3, 'Capture pelo menos 3 fotos do rosto.').max(8) });

export const respostaWebauthnSchema = z.object({ id: z.string().min(1), rawId: z.string().min(1), type: z.literal('public-key'), response: z.record(z.unknown()) }).passthrough();

export const confirmarDigitalSchema = z.object({ desafioId: idSchema, resposta: respostaWebauthnSchema });

export const terminalSchema = z.object({ nome: z.string().trim().min(2, 'Dê um nome ao aparelho.').max(80) });

export const iniciarBatidaSchema = z.object({ usuarioId: idSchema });

export const localSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  precisao: z.number().min(0).max(100000).optional(),
});

export const baterSchema = z.object({
  desafioId: idSchema,
  /** Rosto lido (método facial). */
  descritor: descritorSchema.optional(),
  /** Movimento que a pessoa fez na prova de vida. */
  provaFeita: z.string().max(20).optional(),
  /** Resposta do aparelho (método digital). */
  webauthn: respostaWebauthnSchema.optional(),
  /** Foto em base64 (com ou sem o prefixo data:image/jpeg). */
  foto: z.string().max(400_000).optional(),
  local: localSchema.optional(),
});
export type BaterDTO = z.infer<typeof baterSchema>;

export const espelhoQuerySchema = z.object({
  usuarioId: idSchema,
  mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Mês no formato AAAA-MM.'),
});

export const ajusteSchema = z.discriminatedUnion('acao', [
  z.object({
    acao: z.literal('INCLUIR'),
    usuarioId: idSchema,
    registradoEm: z.string().datetime({ offset: true }),
    tipo: z.nativeEnum(TipoBatida).refine((t) => t !== TipoBatida.CANCELAMENTO, 'Use "cancelar" para anular uma batida.'),
    justificativa: z.string().trim().min(10, 'Explique o motivo (pelo menos 10 letras).').max(500),
  }),
  z.object({
    acao: z.literal('CANCELAR'),
    registroId: idSchema,
    justificativa: z.string().trim().min(10, 'Explique o motivo (pelo menos 10 letras).').max(500),
  }),
]);
export type AjusteDTO = z.infer<typeof ajusteSchema>;
