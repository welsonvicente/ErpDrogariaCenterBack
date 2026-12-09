import { z } from 'zod';

/** CNPJ com dígitos verificadores corretos (aceita com ou sem máscara). */
export function cnpjValido(valor: string): boolean {
  const d = valor.replace(/\D/g, '');
  if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
  const digito = (base: string) => {
    let soma = 0;
    let peso = base.length - 7;
    for (const c of base) {
      soma += Number(c) * peso--;
      if (peso < 2) peso = 9;
    }
    const resto = soma % 11;
    return resto < 2 ? 0 : 11 - resto;
  };
  return digito(d.slice(0, 12)) === Number(d[12]) && digito(d.slice(0, 13)) === Number(d[13]);
}

export const salvarConfiguracaoFiscalSchema = z
  .object({
  cnpj: z
    .string()
    .trim()
    .refine(cnpjValido, 'CNPJ inválido.')
    .transform((v) => v.replace(/\D/g, '')),
  ufAutor: z.number().int().min(11, 'UF inválida.').max(53, 'UF inválida.'),
  ambiente: z.union([z.literal(1), z.literal(2)]),
  consultaAtiva: z.boolean(),
  intervaloMinutos: z.number().int().min(60, 'A SEFAZ exige esperar pelo menos 60 minutos quando não há documentos novos.').max(1440, 'Use no máximo 1440 minutos (24 h).'),
  emailsDestino: z.array(z.string().trim().toLowerCase().email('E-mail inválido.')).max(10, 'Use no máximo 10 destinatários.'),
  enviarEmail: z.boolean(),
  /** Caixa que o Trier lê para importar o XML (vazio = desligado). */
  emailTrier: z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), z.string().trim().toLowerCase().email('E-mail do Trier inválido.').max(160).nullish().transform((v) => v ?? null)),
  avisarResumo: z.boolean(),
  anexarDanfe: z.boolean(),
  limiteAnexosMb: z.number().int().min(1).max(25),
  /** Ciência da operação automática das notas em resumo (só a ciência; nunca as demais manifestações). */
  cienciaAutomatica: z.boolean().optional(),
  /** Trava das rotinas automáticas: só notas emitidas a partir deste dia (AAAA-MM-DD). Obrigatória para ligar qualquer uma delas. */
  automaticoAPartirDe: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? null : v),
    z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data inválida.').refine((v) => !Number.isNaN(new Date(`${v}T00:00:00-03:00`).getTime()), 'Data inválida.').nullish().transform((v) => v ?? null),
  ),
  })
  .superRefine((v, ctx) => {
    if ((v.cienciaAutomatica || v.emailTrier) && !v.automaticoAPartirDe) {
      ctx.addIssue({ code: 'custom', path: ['automaticoAPartirDe'], message: 'Informe a partir de qual data de emissão as rotinas automáticas (ciência automática e envio ao Trier) valem. Sem isso a primeira consulta trataria até 90 dias de notas antigas.' });
    }
  });
export type SalvarConfiguracaoFiscalDTO = z.infer<typeof salvarConfiguracaoFiscalSchema>;

/** Envio dos XML à gestão: modo, horário do lote (HH:MM, Recife) e, se vier, a lista de destinatários. Só ADMIN altera. */
export const salvarEnvioXmlSchema = z.object({
  modoEnvioXml: z.enum(['IMEDIATO', 'LOTE'], { errorMap: () => ({ message: 'Modo de envio inválido (IMEDIATO ou LOTE).' }) }),
  horarioEnvioLote: z.string().trim().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Horário inválido: use HH:MM, de 00:00 a 23:59.'),
  emailsDestino: z.array(z.string().trim().toLowerCase().email('E-mail inválido.')).max(10, 'Use no máximo 10 destinatários.').optional(),
});
export type SalvarEnvioXmlDTO = z.infer<typeof salvarEnvioXmlSchema>;

/** O arquivo vai em base64 dentro do JSON (um .pfx tem poucos KB). */
export const enviarCertificadoSchema = z.object({
  arquivoBase64: z.string().min(100, 'Envie o arquivo do certificado.').max(400_000, 'Arquivo grande demais para um certificado A1.'),
  senha: z.string().min(1, 'Informe a senha do certificado.').max(200),
});
export type EnviarCertificadoDTO = z.infer<typeof enviarCertificadoSchema>;

const textoOpcional = z.string().trim().max(120).optional();
export const listarNotasFiscaisSchema = z.object({
  busca: textoOpcional,
  situacao: z.enum(['AUTORIZADA', 'CANCELADA', 'DENEGADA']).optional(),
  tipoDocumento: z.enum(['RESUMO', 'COMPLETA']).optional(),
  manifestacao: z.enum(['SEM_MANIFESTACAO', 'CIENCIA', 'CONFIRMACAO', 'DESCONHECIMENTO', 'NAO_REALIZADA']).optional(),
  emitente: z.string().trim().max(20).optional(),
  de: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  ate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  lida: z.enum(['true', 'false']).optional(),
  pagina: z.coerce.number().int().min(1).default(1),
  porPagina: z.coerce.number().int().min(1).max(100).default(25),
});
export type ListarNotasFiscaisDTO = z.infer<typeof listarNotasFiscaisSchema>;

export const atualizarNotaFiscalSchema = z.object({
  lida: z.boolean().optional(),
  observacao: z.string().trim().max(1000).nullable().optional(),
});
export type AtualizarNotaFiscalDTO = z.infer<typeof atualizarNotaFiscalSchema>;

export const manifestarNotaSchema = z
  .object({
    tipo: z.enum(['CIENCIA', 'CONFIRMACAO', 'DESCONHECIMENTO', 'NAO_REALIZADA']),
    justificativa: z.string().trim().max(600).optional(),
  })
  .superRefine((v, ctx) => {
    if (v.tipo === 'NAO_REALIZADA') {
      const n = (v.justificativa ?? '').replace(/\s+/g, ' ').trim().length;
      if (n < 15 || n > 255) ctx.addIssue({ code: 'custom', path: ['justificativa'], message: 'Explique o motivo da operação não realizada (de 15 a 255 caracteres).' });
    }
  });
export type ManifestarNotaDTO = z.infer<typeof manifestarNotaSchema>;
