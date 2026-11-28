/** Contas puras do ponto (rosto, distância na terra, fuso horário) — sem banco, fáceis de testar. */

// ------------------------------------------------------------------ rosto

/** O modelo de reconhecimento facial devolve 128 números por rosto. */
export const TAMANHO_DESCRITOR = 128;

export function distanciaEntreRostos(a: number[], b: number[]): number {
  let soma = 0;
  for (let i = 0; i < a.length; i += 1) soma += (a[i] - b[i]) ** 2;
  return Math.sqrt(soma);
}

/** A menor distância entre o rosto novo e qualquer uma das amostras cadastradas. */
export function melhorDistancia(amostras: number[][], candidato: number[]): number {
  return Math.min(...amostras.map((a) => distanciaEntreRostos(a, candidato)));
}

/** Maior distância entre duas amostras do mesmo conjunto — se for alta, não são da mesma pessoa. */
export function maiorDistanciaEntreAmostras(amostras: number[][]): number {
  let maior = 0;
  for (let i = 0; i < amostras.length; i += 1) {
    for (let j = i + 1; j < amostras.length; j += 1) maior = Math.max(maior, distanciaEntreRostos(amostras[i], amostras[j]));
  }
  return maior;
}

// -------------------------------------------------------------- localização

/** Distância em metros entre dois pontos (fórmula de haversine). */
export function distanciaEmMetros(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const raioTerra = 6371000;
  const rad = (g: number) => (g * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * raioTerra * Math.asin(Math.sqrt(a));
}

// -------------------------------------------------------------- fuso horário

/** Quanto o fuso está à frente do UTC naquele instante, em ms (negativo no Brasil). */
function deslocamentoDoFuso(fuso: string, instante: Date): number {
  const partes = new Intl.DateTimeFormat('en-US', {
    timeZone: fuso,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instante);
  const n = (tipo: string) => Number(partes.find((p) => p.type === tipo)!.value);
  const comoUtc = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'), n('second'));
  return comoUtc - Math.floor(instante.getTime() / 1000) * 1000;
}

/** "2026-11-20" — o dia do calendário daquele instante no fuso da loja. */
export function diaLocal(instante: Date, fuso: string): string {
  const d = new Date(instante.getTime() + deslocamentoDoFuso(fuso, instante));
  return d.toISOString().slice(0, 10);
}

/** "08:01" — a hora local da loja. */
export function horaLocal(instante: Date, fuso: string): string {
  const d = new Date(instante.getTime() + deslocamentoDoFuso(fuso, instante));
  return d.toISOString().slice(11, 16);
}

/** O instante (UTC) em que começa o dia "AAAA-MM-DD" no fuso da loja. */
export function inicioDoDiaLocal(dia: string, fuso: string): Date {
  const [a, m, d] = dia.split('-').map(Number);
  const aproximado = Date.UTC(a, m - 1, d);
  const primeiro = aproximado - deslocamentoDoFuso(fuso, new Date(aproximado));
  // Segunda passada: o deslocamento pode ser outro no instante corrigido (horário de verão).
  return new Date(aproximado - deslocamentoDoFuso(fuso, new Date(primeiro)));
}

/** [início, fim) do mês "AAAA-MM" no fuso da loja. */
export function intervaloDoMes(mes: string, fuso: string): { inicio: Date; fim: Date } {
  const [a, m] = mes.split('-').map(Number);
  const proximo = m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, '0')}`;
  return { inicio: inicioDoDiaLocal(`${mes}-01`, fuso), fim: inicioDoDiaLocal(`${proximo}-01`, fuso) };
}
