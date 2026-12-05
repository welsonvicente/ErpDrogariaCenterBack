import { CoberturaDia, CoberturaHora, ConfigEscala, Faixa, SETORES, Setor, StatusCobertura, Turno } from './tipos';
import { feriadoDe } from './feriados';
import { diaDaSemana, paraMinutos } from './tempo';

/** A cobertura é medida em meias horas: uma pessoa só conta no bloco em que está presente por pelo menos metade dele. */
export const MINUTOS_POR_SLOT = 30;
export const SLOTS_POR_DIA = (24 * 60) / MINUTOS_POR_SLOT;

export type PerfilDia = 'semana' | 'domingo';

/** Domingo e feriado nacional usam o mesmo perfil: horário, mínimos e turno fixo de domingo. */
export function perfilDoDia(data: string): PerfilDia {
  return diaDaSemana(data) === 0 || !!feriadoDe(data) ? 'domingo' : 'semana';
}

/** A loja foi marcada como fechada neste dia (feriado, obra…). */
export function diaFechado(config: ConfigEscala, data: string): boolean {
  return (config.diasFechados ?? []).some((d) => d.data === data);
}

export function faixasDoDia(config: ConfigEscala, data: string): Faixa[] {
  if (diaFechado(config, data)) return [];
  return config.funcionamento[perfilDoDia(data)];
}

/** Os blocos (0–47) em que o turno conta como presença, já sem o intervalo. */
export function slotsDeTrabalho(t: Pick<Turno, 'inicio' | 'fim' | 'intervaloInicio' | 'intervaloFim'>): number[] {
  if (!t.inicio || !t.fim) return [];
  const ini = paraMinutos(t.inicio);
  const fim = paraMinutos(t.fim);
  const pausaIni = t.intervaloInicio && t.intervaloFim ? paraMinutos(t.intervaloInicio) : null;
  const pausaFim = t.intervaloInicio && t.intervaloFim ? paraMinutos(t.intervaloFim) : null;
  const slots: number[] = [];
  for (let s = 0; s < SLOTS_POR_DIA; s++) {
    const a = s * MINUTOS_POR_SLOT;
    const b = a + MINUTOS_POR_SLOT;
    let presente = Math.max(0, Math.min(b, fim) - Math.max(a, ini));
    if (pausaIni !== null && pausaFim !== null) presente -= Math.max(0, Math.min(b, pausaFim) - Math.max(a, pausaIni));
    if (presente * 2 >= MINUTOS_POR_SLOT) slots.push(s);
  }
  return slots;
}

export function minimoNaHora(config: ConfigEscala, data: string, setor: Setor, hora: number): number {
  if (diaFechado(config, data)) return 0;
  const configurado = config.minimos[perfilDoDia(data)][setor][String(hora)] ?? 0;
  // garantia: em todo o horário de funcionamento, ao menos uma pessoa em cada setor (balcão, entregas e WhatsApp)
  if (config.garantirCobertura !== false && horaAberta(config, data, hora)) return Math.max(1, configurado);
  return configurado;
}

export function extraDeReforcoNaHora(config: ConfigEscala, data: string, setor: Setor, hora: number): number {
  if (diaFechado(config, data)) return 0;
  const dow = diaDaSemana(data);
  let extra = 0;
  for (const r of config.reforcos) {
    if (r.setor !== setor || hora < r.deHora || hora >= r.ateHora) continue;
    if (r.dias.length > 0 && !r.dias.includes(dow)) continue;
    extra = Math.max(extra, r.extra);
  }
  return extra;
}

export function horaAberta(config: ConfigEscala, data: string, hora: number): boolean {
  const ini = hora * 60;
  const fim = ini + 60;
  return faixasDoDia(config, data).some((f) => paraMinutos(f.inicio) < fim && paraMinutos(f.fim) > ini);
}

export type PresencaPorSetor = Record<Setor, number[]>;

export function presencaVazia(): PresencaPorSetor {
  return { BALCAO: new Array(SLOTS_POR_DIA).fill(0), WHATSAPP: new Array(SLOTS_POR_DIA).fill(0), ENTREGAS: new Array(SLOTS_POR_DIA).fill(0) };
}

/** Soma a presença dos turnos de TRABALHO de um dia, por setor e por bloco de meia hora. */
export function presencaDosTurnos(turnos: Turno[]): PresencaPorSetor {
  const presenca = presencaVazia();
  for (const t of turnos) {
    if (t.tipo !== 'TRABALHO' || !t.setor) continue;
    for (const s of slotsDeTrabalho(t)) presenca[t.setor][s] += 1;
  }
  return presenca;
}

function statusDaHora(presentes: number, minimo: number, extra: number, aberta: boolean, excessoAcima: number): StatusCobertura {
  if (!aberta) return presentes > 0 ? 'EXCESSO' : 'FECHADO';
  if (presentes < minimo) return 'FALTA';
  if (presentes === minimo) return 'MINIMO';
  if (presentes >= minimo + extra + excessoAcima) return 'EXCESSO';
  if (extra > 0 && presentes >= minimo + extra) return 'REFORCO';
  return 'ADEQUADA';
}

/** Mapa de cobertura de um dia, hora a hora e por setor. A hora vale o pior dos seus dois blocos de meia hora. */
export function calcularCobertura(turnosDoDia: Turno[], config: ConfigEscala, data: string): CoberturaDia {
  const presenca = presencaDosTurnos(turnosDoDia);
  const porSetor = { BALCAO: [], WHATSAPP: [], ENTREGAS: [] } as unknown as Record<Setor, CoberturaHora[]>;
  for (const setor of SETORES) {
    const horas: CoberturaHora[] = [];
    for (let hora = 0; hora < 24; hora++) {
      const presentes = Math.min(presenca[setor][hora * 2], presenca[setor][hora * 2 + 1]);
      const minimo = minimoNaHora(config, data, setor, hora);
      const extra = minimo > 0 ? extraDeReforcoNaHora(config, data, setor, hora) : 0;
      horas.push({
        hora,
        presentes,
        minimo,
        desejado: minimo + extra,
        status: statusDaHora(presentes, minimo, extra, horaAberta(config, data, hora), config.excessoAcima),
      });
    }
    porSetor[setor] = horas;
  }
  return { data, porSetor };
}
