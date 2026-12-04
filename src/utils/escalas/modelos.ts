import type { ModeloEscala, PerfilColaborador, RegrasTrabalhistas } from './tipos';

/** Os três modelos que o gerente escolhe nas configurações e ao gerar uma escala. */
export const MODELOS_ESCOLHA: ModeloEscala[] = ['CINCO_DOIS', 'SEIS_UM', 'DOZE_TRINTA_SEIS'];

const OITO_HORAS = 8 * 60;

/** Carga semanal do 5x2 hoje: 42h (a meta é 40h; muda na configuração). */
export const CARGA_CINCO_DOIS_PADRAO_MIN = 42 * 60;

const fmtHoras = (min: number) => {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`;
};

/** Dias de trabalho por semana que o modelo implica (12x36 alterna: 3,5 em média). */
export function diasDoModelo(modelo: ModeloEscala, diasPersonalizado: number | null): number {
  switch (modelo) {
    case 'CINCO_DOIS':
      return 5;
    case 'SEIS_UM':
      return 6;
    case 'DOZE_TRINTA_SEIS':
      return 3.5;
    default:
      return diasPersonalizado ?? 6;
  }
}

/**
 * Confere se o modelo escolhido para a pessoa cabe nas regras trabalhistas configuradas e devolve os
 * avisos (texto pronto). Não bloqueia nada: quem decide é o gerente. Regras usadas:
 *  - jornada normal de 8h/dia; até o limite diário configurado só com acordo de compensação de horas;
 *  - carga semanal acima do limite configurado (44h por padrão);
 *  - 12x36 só vale com acordo individual escrito ou convenção/acordo coletivo (CLT, art. 59-A).
 */
export function avisosDoModelo(p: Pick<PerfilColaborador, 'nome' | 'modelo' | 'cargaSemanalMin' | 'diasTrabalhoSemana'>, regras: RegrasTrabalhistas): string[] {
  const avisos: string[] = [];
  if (p.cargaSemanalMin > regras.jornadaMaximaSemanalMin) {
    avisos.push(`${p.nome}: carga de ${fmtHoras(p.cargaSemanalMin)} por semana passa do limite de ${fmtHoras(regras.jornadaMaximaSemanalMin)}.`);
  }
  if (p.modelo === 'DOZE_TRINTA_SEIS') {
    avisos.push(`${p.nome}: a escala 12x36 só é permitida com acordo individual escrito ou convenção/acordo coletivo (CLT, art. 59-A). A jornada de 12h passa do limite diário de ${fmtHoras(regras.jornadaMaximaDiariaMin)}.`);
    return avisos;
  }
  const dias = diasDoModelo(p.modelo, p.diasTrabalhoSemana);
  const porDia = p.cargaSemanalMin / dias;
  const rotulo = p.modelo === 'CINCO_DOIS' ? '5x2' : p.modelo === 'SEIS_UM' ? '6x1' : `${dias} dias por semana`;
  if (porDia > regras.jornadaMaximaDiariaMin) {
    avisos.push(`${p.nome}: na escala ${rotulo}, ${fmtHoras(p.cargaSemanalMin)} por semana dá ${fmtHoras(porDia)} por dia, acima do limite diário de ${fmtHoras(regras.jornadaMaximaDiariaMin)}. Não cabe.`);
  } else if (porDia > OITO_HORAS) {
    avisos.push(`${p.nome}: na escala ${rotulo}, ${fmtHoras(p.cargaSemanalMin)} por semana dá ${fmtHoras(porDia)} por dia, acima de 8h. Precisa de acordo de compensação de horas.`);
  }
  return avisos;
}

/** Aplica um modelo escolhido na geração a todas as pessoas (o cadastro de cada um não muda). */
export function comModeloForcado<T extends PerfilColaborador>(perfis: T[], modelo: ModeloEscala | null | undefined, cargaCincoDoisMin: number = CARGA_CINCO_DOIS_PADRAO_MIN): T[] {
  if (!modelo) return perfis;
  return perfis.map((p) => ({ ...p, modelo, diasTrabalhoSemana: null, ...(modelo === 'CINCO_DOIS' ? { cargaSemanalMin: cargaCincoDoisMin } : {}) }));
}

/** Quem está no 5x2 trabalha a carga do 5x2 definida na configuração, qualquer que seja a carga gravada no cadastro. */
export function comCargaDoCincoDois<T extends PerfilColaborador>(perfis: T[], cargaCincoDoisMin: number = CARGA_CINCO_DOIS_PADRAO_MIN): T[] {
  return perfis.map((p) => (p.modelo === 'CINCO_DOIS' ? { ...p, cargaSemanalMin: cargaCincoDoisMin } : p));
}
