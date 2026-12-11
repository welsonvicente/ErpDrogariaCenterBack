import { z } from 'zod';

export const DIAS_SEM_VENDA_MIN = 15;
export const DIAS_SEM_VENDA_MAX = 730;
export const DIAS_SEM_VENDA_PADRAO = 90;
/** 0 = não ignora nada: o relatório "Produtos parados" do Trier (conferido item a item) também lista o que chegou há pouco. */
export const DIAS_ENTRADA_RECENTE_PADRAO = 0;

const urlBase = z
  .string()
  .trim()
  .min(1, 'Informe o endereço do servidor Trier.')
  .max(300)
  .refine((v) => !/\s/.test(v), 'O endereço não pode ter espaços.');

/** `token` é opcional ao ATUALIZAR (vazio = manter o que já está salvo); na 1ª vez o service exige. */
export const salvarConexaoTrierSchema = z.object({
  urlBase,
  token: z.string().trim().max(4000).optional(),
  diasSemVenda: z.number().int().min(DIAS_SEM_VENDA_MIN, `Use pelo menos ${DIAS_SEM_VENDA_MIN} dias.`).max(DIAS_SEM_VENDA_MAX, `Use no máximo ${DIAS_SEM_VENDA_MAX} dias.`).default(DIAS_SEM_VENDA_PADRAO),
  diasEntradaRecente: z.number().int().min(0, 'Use 0 ou mais dias.').max(365, 'Use no máximo 365 dias.').default(DIAS_ENTRADA_RECENTE_PADRAO),
});
export type SalvarConexaoTrierDTO = z.infer<typeof salvarConexaoTrierSchema>;

/** Testar uma conexão ainda não salva: qualquer campo omitido cai no que está salvo. */
export const testarConexaoTrierSchema = z.object({
  urlBase: urlBase.optional(),
  token: z.string().trim().max(4000).optional(),
});
export type TestarConexaoTrierDTO = z.infer<typeof testarConexaoTrierSchema>;

/** Lista de produtos para a tela Preço de venda. diasVendas 0 = sem ler vendas. */
export const buscarListaPrecoSchema = z.object({
  diasVendas: z.number().int().min(0, 'Use 0 ou mais dias.').max(365, 'Use no máximo 365 dias.').default(90),
});
