import { calcularCobertura } from './cobertura';
import { SETORES, Setor, Turno, ConfigEscala } from './tipos';

const fmtFaixa = (de: number, ate: number) => `${String(de).padStart(2, '0')}h–${String(ate).padStart(2, '0')}h`;

/** Métricas de uma lista de turnos de um período — as mesmas que o simulador usa para comparar cenários. */
export function metricasDeCobertura(turnos: Turno[], config: ConfigEscala, datas: string[]) {
  const porData = new Map<string, Turno[]>();
  for (const t of turnos) porData.set(t.data, [...(porData.get(t.data) ?? []), t]);
  const porSetor = Object.fromEntries(SETORES.map((s) => [s, { horasEmFalta: 0, horasSemNinguem: 0, pessoaHorasFaltando: 0, horasNoMinimo: 0, horasDeReforco: 0, horasComExcesso: 0 }])) as Record<Setor, { horasEmFalta: number; horasSemNinguem: number; pessoaHorasFaltando: number; horasNoMinimo: number; horasDeReforco: number; horasComExcesso: number }>;
  const dias: Array<{ data: string; setor: Setor; faixas: string[]; horasEmFalta: number }> = [];
  for (const data of datas) {
    const cob = calcularCobertura(porData.get(data) ?? [], config, data);
    for (const setor of SETORES) {
      const faixas: string[] = [];
      let inicioFaixa: number | null = null;
      let horas = 0;
      cob.porSetor[setor].forEach((h, i, todas) => {
        const m = porSetor[setor];
        if (h.status === 'FALTA') {
          m.horasEmFalta++;
          m.pessoaHorasFaltando += h.minimo - h.presentes;
          if (h.presentes === 0) m.horasSemNinguem++;
          horas++;
          if (inicioFaixa === null) inicioFaixa = h.hora;
        }
        if (h.status === 'MINIMO') m.horasNoMinimo++;
        if (h.status === 'REFORCO') m.horasDeReforco++;
        if (h.status === 'EXCESSO' && h.minimo > 0) m.horasComExcesso++;
        if (inicioFaixa !== null && (h.status !== 'FALTA' || i === todas.length - 1)) {
          faixas.push(fmtFaixa(inicioFaixa, h.status === 'FALTA' ? h.hora + 1 : h.hora));
          inicioFaixa = null;
        }
      });
      if (horas > 0) dias.push({ data, setor, faixas, horasEmFalta: horas });
    }
  }
  return { porSetor, diasComFalta: dias };
}

