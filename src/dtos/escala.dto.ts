import { z } from 'zod';
import { DATA_VALIDA, HORA_VALIDA, dataValida, diferencaDias, paraMinutos } from '../utils/escalas/tempo';
import { MODELOS_ESCALA, SETORES, STATUS_COLABORADOR, TIPOS_DIA, VINCULOS } from '../utils/escalas/tipos';

export const idSchema = z.string().uuid('Id inválido.');

const hora = z.string().regex(HORA_VALIDA, 'Use o formato HH:MM.');
const data = z.string().regex(DATA_VALIDA, 'Use o formato AAAA-MM-DD.').refine(dataValida, 'Data inexistente.');
const setor = z.enum(SETORES);
const diaDaSemana = z.number().int().min(0).max(6);

const faixa = z.object({ inicio: hora, fim: hora }).refine((f) => paraMinutos(f.fim) > paraMinutos(f.inicio), 'O fim precisa ser depois do início.');

const faixasSchema = z
  .array(faixa)
  .max(4)
  .superRefine((faixas, ctx) => {
    const ordenadas = [...faixas].sort((a, b) => paraMinutos(a.inicio) - paraMinutos(b.inicio));
    for (let i = 1; i < ordenadas.length; i++) {
      if (paraMinutos(ordenadas[i].inicio) < paraMinutos(ordenadas[i - 1].fim)) ctx.addIssue({ code: 'custom', message: 'As faixas de funcionamento não podem se sobrepor.' });
    }
  });

/** { "7": 2, "8": 2, … } — pessoas mínimas por hora cheia. */
const minimosDoSetor = z.record(z.string().regex(/^(?:[0-9]|1[0-9]|2[0-3])$/), z.number().int().min(0).max(30));
const minimosPorSetor = z.object({ BALCAO: minimosDoSetor, WHATSAPP: minimosDoSetor, ENTREGAS: minimosDoSetor });

export const configEscalaSchema = z.object({
  funcionamento: z.object({ semana: faixasSchema, domingo: faixasSchema }),
  minimos: z.object({ semana: minimosPorSetor, domingo: minimosPorSetor }),
  reforcos: z
    .array(
      z
        .object({ setor, deHora: z.number().int().min(0).max(23), ateHora: z.number().int().min(1).max(24), extra: z.number().int().min(1).max(10), dias: z.array(diaDaSemana).max(7) })
        .refine((r) => r.ateHora > r.deHora, 'O reforço precisa terminar depois de começar.'),
    )
    .max(40),
  regras: z.object({
    descansoMinimoHoras: z.number().min(0).max(24),
    jornadaMaximaDiariaMin: z.number().int().min(60).max(16 * 60),
    jornadaMaximaSemanalMin: z.number().int().min(60).max(70 * 60),
    jornadaParaIntervaloLongoMin: z.number().int().min(60).max(12 * 60),
    intervaloLongoMin: z.number().int().min(0).max(4 * 60),
    intervaloCurtoMin: z.number().int().min(0).max(2 * 60),
    maxDiasConsecutivos: z.number().int().min(1).max(14),
    toleranciaCargaMin: z.number().int().min(0).max(24 * 60),
  }),
  excessoAcima: z.number().int().min(1).max(10),
  modeloPadrao: z.enum(MODELOS_ESCALA).optional(),
  garantirCobertura: z.boolean().optional(),
  cargaCincoDoisMin: z.number().int().min(20 * 60).max(44 * 60).optional(),
  trocas: z.object({ exigirAceiteColega: z.boolean() }).optional(),
  rodizioJanelaDias: z.number().int().min(14).max(365).optional(),
});
export type ConfigEscalaDTO = z.infer<typeof configEscalaSchema>;

const indisponibilidade = z
  .object({
    dias: z.array(diaDaSemana).max(7),
    inicio: hora,
    fim: hora,
    motivo: z.string().trim().max(120).nullable().optional(),
  })
  .refine((i) => paraMinutos(i.fim) > paraMinutos(i.inicio), { message: 'O fim da indisponibilidade precisa ser depois do início.', path: ['fim'] });

export const colaboradorEscalaSchema = z
  .object({
    cargo: z.string().trim().min(2).max(60),
    setorPrincipal: setor,
    setoresExtras: z.array(setor).max(3),
    modelo: z.enum(MODELOS_ESCALA),
    cargaSemanalMin: z.number().int().min(60).max(60 * 60),
    diasTrabalhoSemana: z.number().int().min(1).max(7).nullable(),
    horarioHabitual: faixa.nullable(),
    horarioFixo: z.boolean(),
    intervaloMin: z.number().int().min(0).max(4 * 60).nullable(),
    diasFolga: z.array(diaDaSemana).max(7),
    podeSubstituirEntrega: z.boolean(),
    substitutoAtivo: z.boolean(),
    substitutoImediato: z.boolean().default(false),
    horarioLivreDomingo: z.boolean().default(false),
    dataAdmissao: data.nullable().default(null),
    vinculo: z.enum(VINCULOS).nullable().default(null),
    trabalhaDomingo: z.boolean().default(true),
    trabalhaFeriado: z.boolean().default(true),
    indisponibilidades: z.array(indisponibilidade).max(14).default([]),
    intervaloInicioFixo: hora.nullable().default(null),
    ativo: z.boolean(),
    observacoes: z.string().trim().max(500).nullable(),
    status: z.enum(STATUS_COLABORADOR).default('ATIVO'),
    recado: z.string().trim().max(500).nullable().default(null),
  })
  .refine((c) => !c.horarioFixo || c.horarioHabitual !== null, { message: 'Para fixar o horário, informe o horário habitual.', path: ['horarioHabitual'] })
  .refine((c) => c.modelo !== 'PERSONALIZADO' || c.diasTrabalhoSemana !== null, { message: 'Informe quantos dias por semana a pessoa trabalha.', path: ['diasTrabalhoSemana'] });
export type ColaboradorEscalaDTO = z.infer<typeof colaboradorEscalaSchema>;

export const modeloTurnoSchema = z
  .object({
    nome: z.string().trim().min(2).max(60),
    inicio: hora,
    fim: hora,
    intervaloMin: z.number().int().min(0).max(5 * 60),
    dias: z.array(diaDaSemana).max(7),
    ativo: z.boolean(),
  })
  .refine((m) => paraMinutos(m.fim) > paraMinutos(m.inicio), { message: 'O fim precisa ser depois do início.', path: ['fim'] });
export type ModeloTurnoDTO = z.infer<typeof modeloTurnoSchema>;

const MAX_DIAS_ESCALA = 62;

export const gerarEscalaSchema = z
  .object({
    nome: z.string().trim().min(2).max(120).optional(),
    tipo: z.enum(['SEMANAL', 'QUINZENAL', 'MENSAL', 'PERSONALIZADO']),
    dataInicio: data,
    dataFim: data,
    simulacao: z.boolean().default(false),
    /** Usa este modelo para todos nesta escala (5x2, 6x1 ou 12x36). Vazio = o modelo do cadastro de cada um. */
    modelo: z.enum(['CINCO_DOIS', 'SEIS_UM', 'DOZE_TRINTA_SEIS']).optional(),
    /** Troca o conjunto de pessoas (só em simulação): quais usuários entram, ignorando o cadastro. Padrão = todos os ativos. */
    usuarioIds: z.array(idSchema).max(60).optional(),
  })
  .refine((e) => e.dataFim >= e.dataInicio, { message: 'A data final não pode ser antes da inicial.', path: ['dataFim'] })
  .refine((e) => e.dataFim < e.dataInicio || diferencaDias(e.dataInicio, e.dataFim) < MAX_DIAS_ESCALA, { message: `O período pode ter no máximo ${MAX_DIAS_ESCALA} dias.`, path: ['dataFim'] });
export type GerarEscalaDTO = z.infer<typeof gerarEscalaSchema>;

export const regerarEscalaSchema = z.object({
  /** true = mantém o que foi editado à mão (padrão). false = recomeça do zero. */
  preservarManuais: z.boolean().default(true),
  motivo: z.string().trim().max(300).optional(),
});

export const turnoSchema = z
  .object({
    usuarioId: idSchema,
    data,
    tipo: z.enum(TIPOS_DIA),
    inicio: hora.nullable().optional(),
    fim: hora.nullable().optional(),
    intervaloInicio: hora.nullable().optional(),
    intervaloFim: hora.nullable().optional(),
    setor: setor.nullable().optional(),
    funcao: z.string().trim().max(20).nullable().optional(),
    cobrindoUsuarioId: idSchema.nullable().optional(),
    observacao: z.string().trim().max(300).nullable().optional(),
    motivo: z.string().trim().max(300).optional(),
  })
  .refine((t) => t.tipo !== 'TRABALHO' || (!!t.inicio && !!t.fim && !!t.setor), { message: 'Para um dia de trabalho, informe início, fim e setor.', path: ['inicio'] });
export type TurnoDTO = z.infer<typeof turnoSchema>;

export const publicarSchema = z.object({
  /** O gerente viu os conflitos e quer publicar mesmo assim. */
  confirmarConflitos: z.boolean().default(false),
  motivo: z.string().trim().max(300).optional(),
});

export const duplicarSchema = z.object({
  nome: z.string().trim().min(2).max(120).optional(),
  dataInicio: data,
  dataFim: data.optional(),
  /** true = a cópia é uma simulação (não vira oficial, não notifica ninguém). */
  simulacao: z.boolean().optional(),
});

export const exportarQuerySchema = z.object({ formato: z.enum(['pdf', 'xlsx']) });

export const compararQuerySchema = z.object({ com: idSchema });

export const dataQuerySchema = z.object({ data });

export const listarQuerySchema = z.object({
  simulacao: z.enum(['true', 'false']).optional(),
  status: z.enum(['RASCUNHO', 'APROVADA', 'PUBLICADA', 'ARQUIVADA']).optional(),
});

/** Conferência de capacidade: período (até 62 dias) e, opcionalmente, o modelo que será forçado na geração. */
export const capacidadeQuerySchema = z
  .object({ inicio: data, fim: data, modelo: z.enum(['CINCO_DOIS', 'SEIS_UM', 'DOZE_TRINTA_SEIS']).optional() })
  .refine((p) => p.fim >= p.inicio && diferencaDias(p.inicio, p.fim) < MAX_DIAS_ESCALA, { message: `Período inválido (no máximo ${MAX_DIAS_ESCALA} dias).` });

export const periodoQuerySchema = z
  .object({ inicio: data, fim: data })
  .refine((p) => p.fim >= p.inicio && diferencaDias(p.inicio, p.fim) < 93, { message: 'Período inválido (no máximo 93 dias).' });

export const trocaSchema = z
  .object({
    tipo: z.enum(['HORARIO', 'TURNO', 'DIA', 'FOLGA', 'SUBSTITUICAO', 'AUSENCIA']),
    destinatarioId: idSchema.nullable().optional(),
    dataOrigem: data,
    dataDestino: data.nullable().optional(),
    inicioDesejado: hora.nullable().optional(),
    fimDesejado: hora.nullable().optional(),
    motivo: z.string().trim().min(3, 'Explique o motivo.').max(500),
  })
  .superRefine((t, ctx) => {
    if (['TURNO', 'DIA', 'SUBSTITUICAO'].includes(t.tipo) && !t.destinatarioId) ctx.addIssue({ code: 'custom', message: 'Escolha o colega.', path: ['destinatarioId'] });
    if (t.tipo === 'DIA' && !t.dataDestino) ctx.addIssue({ code: 'custom', message: 'Escolha o dia desejado.', path: ['dataDestino'] });
    if (t.tipo === 'HORARIO' && (!t.inicioDesejado || !t.fimDesejado)) ctx.addIssue({ code: 'custom', message: 'Informe o horário desejado.', path: ['inicioDesejado'] });
  });
export type TrocaDTO = z.infer<typeof trocaSchema>;

export const respostaColegaSchema = z.object({ aceitar: z.boolean() });

export const decisaoTrocaSchema = z.object({
  aprovar: z.boolean(),
  motivo: z.string().trim().max(500).optional(),
  /** Aprovar mesmo com conflitos apontados pela validação. */
  confirmarConflitos: z.boolean().default(false),
});

export const relatorioQuerySchema = z
  .object({
    inicio: data,
    fim: data,
    setor: setor.optional(),
    usuarioId: idSchema.optional(),
    /** Só usado na exportação. */
    formato: z.enum(['pdf', 'xlsx']).optional(),
  })
  .refine((r) => r.fim >= r.inicio && diferencaDias(r.inicio, r.fim) < 366, { message: 'Período inválido (no máximo 366 dias).', path: ['fim'] });

export const TIPOS_AUSENCIA = ['FERIAS', 'ATESTADO', 'AFASTAMENTO', 'OUTRO'] as const;

export const ausenciaSchema = z
  .object({
    usuarioId: idSchema,
    tipo: z.enum(TIPOS_AUSENCIA).default('FERIAS'),
    dataInicio: data,
    dataFim: data,
    observacao: z.string().trim().max(300).nullable().optional(),
  })
  .refine((a) => a.dataFim >= a.dataInicio, { message: 'A data final não pode ser antes da inicial.', path: ['dataFim'] })
  .refine((a) => (new Date(`${a.dataFim}T00:00:00Z`).getTime() - new Date(`${a.dataInicio}T00:00:00Z`).getTime()) / 86400000 <= 365, { message: 'O período não pode passar de um ano.', path: ['dataFim'] });
export type AusenciaDTO = z.infer<typeof ausenciaSchema>;

export const renomearEscalaSchema = z.object({ nome: z.string().trim().min(2, 'Informe um nome com pelo menos 2 letras.').max(120) });

/** Marca a loja como fechada num dia (feriado, obra, evento). */
export const diaFechadoSchema = z.object({ data, motivo: z.string().trim().max(120).nullable().optional() });
export type DiaFechadoDTO = z.infer<typeof diaFechadoSchema>;
export const diaFechadoParamSchema = z.object({ data });

export const ausenciasQuerySchema = z.object({ usuarioId: idSchema.optional() });

export const removerFuncaoSchema = z.object({
  usuarioId: idSchema,
  data,
  setor,
  /** DIA = só neste dia; SEMPRE = também tira a função do cadastro da pessoa. */
  escopo: z.enum(['DIA', 'SEMPRE']),
  motivo: z.string().trim().max(300).optional(),
});
export type RemoverFuncaoDTO = z.infer<typeof removerFuncaoSchema>;
