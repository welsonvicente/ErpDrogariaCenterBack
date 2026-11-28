import { calcularMinutosDoDia } from '../services/PontoRegistroService';
import { TipoBatida } from '../models/Ponto';
import { diaLocal, distanciaEmMetros, distanciaEntreRostos, horaLocal, inicioDoDiaLocal, intervaloDoMes, maiorDistanciaEntreAmostras, melhorDistancia } from './ponto';

describe('rosto', () => {
  it('distância entre rostos e escolha da melhor amostra', () => {
    expect(distanciaEntreRostos([0, 0], [3, 4])).toBe(5);
    expect(melhorDistancia([[0, 0], [10, 10]], [3, 4])).toBe(5);
    expect(melhorDistancia([[0, 0], [3, 4]], [3, 4])).toBe(0);
    expect(maiorDistanciaEntreAmostras([[0, 0], [3, 4], [0, 1]])).toBe(5);
    expect(maiorDistanciaEntreAmostras([[1, 1]])).toBe(0);
  });
});

describe('localização', () => {
  it('haversine: um grau de latitude ≈ 111 km; o mesmo ponto = 0', () => {
    expect(distanciaEmMetros(-8, -35, -8, -35)).toBe(0);
    expect(Math.round(distanciaEmMetros(0, 0, 1, 0) / 1000)).toBe(111);
  });
});

describe('fuso horário da loja (America/Recife, UTC−3)', () => {
  it('converte o instante para o dia e a hora locais', () => {
    const instante = new Date('2026-11-10T02:30:00Z'); // ainda é dia 9 à noite no Recife
    expect(diaLocal(instante, 'America/Recife')).toBe('2026-11-09');
    expect(horaLocal(instante, 'America/Recife')).toBe('23:30');
    expect(diaLocal(new Date('2026-11-10T03:00:00Z'), 'America/Recife')).toBe('2026-11-10');
  });

  it('início do dia e limites do mês no fuso da loja', () => {
    expect(inicioDoDiaLocal('2026-11-10', 'America/Recife').toISOString()).toBe('2026-11-10T03:00:00.000Z');
    const { inicio, fim } = intervaloDoMes('2026-11', 'America/Recife');
    expect(inicio.toISOString()).toBe('2026-11-01T03:00:00.000Z');
    expect(fim.toISOString()).toBe('2026-12-01T03:00:00.000Z');
    expect(intervaloDoMes('2026-12', 'America/Recife').fim.toISOString()).toBe('2027-01-01T03:00:00.000Z');
  });
});

describe('horas trabalhadas do dia', () => {
  const b = (tipo: TipoBatida, hora: string) => ({ tipo, registradoEm: new Date(`2026-11-10T${hora}:00Z`) });

  it('soma de cada entrada até a saída seguinte', () => {
    const dia = [b(TipoBatida.ENTRADA, '08:00'), b(TipoBatida.SAIDA_INTERVALO, '12:00'), b(TipoBatida.RETORNO_INTERVALO, '13:00'), b(TipoBatida.SAIDA, '18:00')];
    expect(calcularMinutosDoDia(dia)).toEqual({ minutos: 540, incompleto: false });
  });

  it('não importa a ordem em que as batidas chegam', () => {
    const dia = [b(TipoBatida.SAIDA, '17:00'), b(TipoBatida.ENTRADA, '08:00')];
    expect(calcularMinutosDoDia(dia)).toEqual({ minutos: 540, incompleto: false });
  });

  it('sequência quebrada vira "incompleto"', () => {
    expect(calcularMinutosDoDia([b(TipoBatida.ENTRADA, '08:00')])).toEqual({ minutos: 0, incompleto: true });
    expect(calcularMinutosDoDia([b(TipoBatida.SAIDA, '17:00')])).toEqual({ minutos: 0, incompleto: true });
    expect(calcularMinutosDoDia([b(TipoBatida.ENTRADA, '08:00'), b(TipoBatida.ENTRADA, '09:00'), b(TipoBatida.SAIDA, '12:00')])).toEqual({ minutos: 180, incompleto: true });
    expect(calcularMinutosDoDia([])).toEqual({ minutos: 0, incompleto: false });
  });
});
