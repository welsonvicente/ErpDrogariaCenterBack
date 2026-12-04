import { ConfigEscala, MinimosPorSetor, Reforco, RegrasTrabalhistas, SETORES, Setor } from './tipos';
import { paraMinutos } from './tempo';

/** Mínimo por hora a partir das faixas de funcionamento: `porSetor[setor]` pessoas em toda hora aberta. */
export function minimosUniformes(faixas: Array<{ inicio: string; fim: string }>, porSetor: Record<Setor, number>): MinimosPorSetor {
  const resultado = { BALCAO: {}, WHATSAPP: {}, ENTREGAS: {} } as MinimosPorSetor;
  for (const faixa of faixas) {
    for (let h = Math.floor(paraMinutos(faixa.inicio) / 60); h < Math.ceil(paraMinutos(faixa.fim) / 60); h++) {
      for (const setor of SETORES) resultado[setor][String(h)] = porSetor[setor];
    }
  }
  return resultado;
}

export const REGRAS_PADRAO: RegrasTrabalhistas = {
  descansoMinimoHoras: 11,
  jornadaMaximaDiariaMin: 10 * 60,
  jornadaMaximaSemanalMin: 44 * 60,
  jornadaParaIntervaloLongoMin: 6 * 60,
  intervaloLongoMin: 60,
  intervaloCurtoMin: 15,
  maxDiasConsecutivos: 6,
  toleranciaCargaMin: 2 * 60,
};

/**
 * Pico de entregas (referência de novembro/2026: 55,6% dos pedidos entre 15h e 21h, com o auge das
 * 18h às 20h) e fim de tarde no balcão. São desejos, não mínimos: o gerador tenta atender depois do mínimo.
 */
export const REFORCOS_PADRAO: Reforco[] = [
  { setor: 'ENTREGAS', deHora: 18, ateHora: 20, extra: 1, dias: [] },
  { setor: 'BALCAO', deHora: 17, ateHora: 20, extra: 1, dias: [] },
];

/** Loja aberta de segunda a sábado das 07h às 21h; domingo das 08h às 12h e das 15h às 20h. */
export function configPadrao(): ConfigEscala {
  const semana = [{ inicio: '07:00', fim: '21:00' }];
  const domingo = [
    { inicio: '08:00', fim: '12:00' },
    { inicio: '15:00', fim: '20:00' },
  ];
  const minimo: Record<Setor, number> = { BALCAO: 2, WHATSAPP: 1, ENTREGAS: 1 };
  return {
    funcionamento: { semana, domingo },
    minimos: { semana: minimosUniformes(semana, minimo), domingo: minimosUniformes(domingo, minimo) },
    reforcos: REFORCOS_PADRAO.map((r) => ({ ...r, dias: [...r.dias] })),
    regras: { ...REGRAS_PADRAO },
    excessoAcima: 2,
    modeloPadrao: 'SEIS_UM',
    cargaCincoDoisMin: 42 * 60,
    garantirCobertura: true,
    trocas: { exigirAceiteColega: true },
  };
}

export const MODELOS_TURNO_PADRAO = [
  { nome: 'Manhã', inicio: '07:00', fim: '15:20', intervaloMin: 60, dias: [1, 2, 3, 4, 5, 6] },
  { nome: 'Tarde', inicio: '13:40', fim: '21:00', intervaloMin: 60, dias: [1, 2, 3, 4, 5, 6] },
  { nome: 'Domingo manhã', inicio: '08:00', fim: '12:00', intervaloMin: 0, dias: [0] },
  { nome: 'Domingo tarde', inicio: '15:00', fim: '20:00', intervaloMin: 15, dias: [0] },
  { nome: 'Domingo integral', inicio: '08:00', fim: '20:00', intervaloMin: 180, dias: [0] },
];
