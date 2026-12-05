import { dataDaPascoa, feriadoDe, feriadosNacionais } from './feriados';

describe('feriados nacionais', () => {
  it('2027 bate com a lista oficial', () => {
    expect(feriadosNacionais(2027).map((f) => `${f.data} ${f.nome}`)).toEqual([
      '2027-01-01 Confraternização Universal',
      '2027-03-26 Paixão de Cristo',
      '2027-04-21 Tiradentes',
      '2027-05-01 Dia do Trabalho',
      '2027-09-07 Independência do Brasil',
      '2027-10-12 Nossa Senhora Aparecida',
      '2027-11-02 Finados',
      '2027-11-15 Proclamação da República',
      '2027-11-20 Consciência Negra',
      '2027-12-25 Natal',
    ]);
  });

  it('Páscoa e Sexta-feira da Paixão de vários anos', () => {
    expect(dataDaPascoa(2026)).toBe('2026-04-05');
    expect(dataDaPascoa(2028)).toBe('2028-04-16');
    expect(feriadoDe('2026-04-03')?.nome).toBe('Paixão de Cristo');
    expect(feriadoDe('2026-12-09')).toBeUndefined();
  });
});
