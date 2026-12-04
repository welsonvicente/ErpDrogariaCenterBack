/** Utilitários de hora ("HH:MM") e data ("AAAA-MM-DD") sem fuso: tudo calendário de parede. */

export function paraMinutos(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + (m || 0);
}

export function deMinutos(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export const HORA_VALIDA = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DATA_VALIDA = /^\d{4}-\d{2}-\d{2}$/;

/** Dia civil → número de dias desde 1970 (UTC), para somar e comparar sem fuso. */
function diasDesdeEpoca(data: string): number {
  const [a, m, d] = data.split('-').map(Number);
  return Math.floor(Date.UTC(a, m - 1, d) / 86400000);
}

function dataDeDias(dias: number): string {
  const d = new Date(dias * 86400000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

export function somarDias(data: string, n: number): string {
  return dataDeDias(diasDesdeEpoca(data) + n);
}

export function diferencaDias(a: string, b: string): number {
  return diasDesdeEpoca(b) - diasDesdeEpoca(a);
}

/** 0 = domingo … 6 = sábado. */
export function diaDaSemana(data: string): number {
  const [a, m, d] = data.split('-').map(Number);
  return new Date(Date.UTC(a, m - 1, d)).getUTCDay();
}

export function datasDoPeriodo(inicio: string, fim: string): string[] {
  const total = diferencaDias(inicio, fim);
  const lista: string[] = [];
  for (let i = 0; i <= total; i++) lista.push(somarDias(inicio, i));
  return lista;
}

/** Segunda-feira da semana (segunda a domingo) que contém a data. */
export function segundaDaSemana(data: string): string {
  const dow = diaDaSemana(data);
  return somarDias(data, dow === 0 ? -6 : 1 - dow);
}

export function dataValida(data: string): boolean {
  if (!DATA_VALIDA.test(data)) return false;
  return dataDeDias(diasDesdeEpoca(data)) === data;
}
