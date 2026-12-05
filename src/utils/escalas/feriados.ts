/**
 * Feriados nacionais do Brasil (só os de todo o país; Carnaval e Corpus Christi são ponto facultativo e ficam de fora).
 * A loja abre nesses dias com o horário de domingo. Duplicado em frontend/src/utils/feriados.ts: manter os dois iguais.
 */
export interface Feriado {
  data: string;
  nome: string;
}

const pad = (n: number) => String(n).padStart(2, '0');
const iso = (ano: number, mes: number, dia: number) => `${ano}-${pad(mes)}-${pad(dia)}`;

/** Domingo de Páscoa (algoritmo de Meeus/Jones/Butcher). */
export function dataDaPascoa(ano: number): string {
  const a = ano % 19;
  const b = Math.floor(ano / 100);
  const c = ano % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return iso(ano, mes, dia);
}

function menosDias(data: string, n: number): string {
  return new Date(Date.UTC(+data.slice(0, 4), +data.slice(5, 7) - 1, +data.slice(8, 10) - n)).toISOString().slice(0, 10);
}

const cache = new Map<number, Feriado[]>();

export function feriadosNacionais(ano: number): Feriado[] {
  const guardado = cache.get(ano);
  if (guardado) return guardado;
  const lista = [
    { data: iso(ano, 1, 1), nome: 'Confraternização Universal' },
    { data: menosDias(dataDaPascoa(ano), 2), nome: 'Paixão de Cristo' },
    { data: iso(ano, 4, 21), nome: 'Tiradentes' },
    { data: iso(ano, 5, 1), nome: 'Dia do Trabalho' },
    { data: iso(ano, 9, 7), nome: 'Independência do Brasil' },
    { data: iso(ano, 10, 12), nome: 'Nossa Senhora Aparecida' },
    { data: iso(ano, 11, 2), nome: 'Finados' },
    { data: iso(ano, 11, 15), nome: 'Proclamação da República' },
    { data: iso(ano, 11, 20), nome: 'Consciência Negra' },
    { data: iso(ano, 12, 25), nome: 'Natal' },
  ].sort((x, y) => x.data.localeCompare(y.data));
  cache.set(ano, lista);
  return lista;
}

export function feriadoDe(data: string): Feriado | undefined {
  return feriadosNacionais(Number(data.slice(0, 4))).find((f) => f.data === data);
}
