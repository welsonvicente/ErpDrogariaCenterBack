import { perfilDoDia } from './cobertura';
import { diaDaSemana, paraMinutos } from './tempo';
import { Indisponibilidade, PerfilColaborador } from './tipos';

/**
 * Restrições individuais do cadastro: o que a pessoa NÃO pode fazer. Funções puras, usadas pelo gerador (para não
 * escalar nesses dias/horários) e pelo validador (para acusar quando uma edição manual quebra a restrição).
 *
 * "Dia da semana em que não pode trabalhar" já existe e se chama folga fixa (`diasFolga`): não há um segundo campo
 * para a mesma coisa. Aqui entram só as restrições que a folga fixa não expressa.
 */

/** Domingo que cai em feriado vale pelos dois: a pessoa que não trabalha em nenhum dos dois fica de fora. */
function ehFeriadoOuDomingo(data: string): { domingo: boolean; feriado: boolean } {
  const domingo = diaDaSemana(data) === 0;
  return { domingo, feriado: perfilDoDia(data) === 'domingo' && !domingo };
}

/** A pessoa não trabalha nesse dia, por regra do cadastro (folga fixa, "não trabalha aos domingos/feriados"). */
export function diaBloqueado(p: PerfilColaborador, data: string): boolean {
  if (p.diasFolga.includes(diaDaSemana(data))) return true;
  const { domingo, feriado } = ehFeriadoOuDomingo(data);
  if (domingo && p.trabalhaDomingo === false) return true;
  if (feriado && p.trabalhaFeriado === false) return true;
  return false;
}

/** Por que o dia é bloqueado, em linguagem de gerente (para mensagens). */
export function motivoDoBloqueio(p: PerfilColaborador, data: string): string | null {
  if (p.diasFolga.includes(diaDaSemana(data))) return 'é dia de folga fixa';
  const { domingo, feriado } = ehFeriadoOuDomingo(data);
  if (domingo && p.trabalhaDomingo === false) return 'está cadastrado(a) para não trabalhar aos domingos';
  if (feriado && p.trabalhaFeriado === false) return 'está cadastrado(a) para não trabalhar em feriados';
  return null;
}

const fimEmMinutos = (hhmm: string) => (hhmm === '23:59' ? 24 * 60 : paraMinutos(hhmm));

/** A janela trabalhada (minutos desde 00:00) bate com algum horário em que a pessoa declarou não ter disponibilidade? */
export function indisponibilidadeQueBate(p: PerfilColaborador, data: string, iniMin: number, fimMin: number): Indisponibilidade | null {
  const dow = diaDaSemana(data);
  for (const i of p.indisponibilidades ?? []) {
    if (i.dias.length > 0 && !i.dias.includes(dow)) continue;
    const de = paraMinutos(i.inicio);
    const ate = fimEmMinutos(i.fim);
    if (iniMin < ate && fimMin > de) return i;
  }
  return null;
}

/** Antes da data de admissão a pessoa ainda não faz parte da equipe. */
export function antesDaAdmissao(p: PerfilColaborador, data: string): boolean {
  return !!p.dataAdmissao && data < p.dataAdmissao;
}

/**
 * Quantos domingos/feriados cada pessoa trabalhou no histórico, para o rodízio. Contados juntos (a loja abre nos
 * dois com o mesmo perfil de horário). `trabalhados` são os turnos TRABALHO da janela anterior, já sem duplicatas.
 */
export function contarEspeciaisTrabalhados(trabalhados: Array<{ usuarioId: string; data: string }>): Record<string, number> {
  const total: Record<string, number> = {};
  for (const t of trabalhados) {
    if (perfilDoDia(t.data) !== 'domingo') continue;
    total[t.usuarioId] = (total[t.usuarioId] ?? 0) + 1;
  }
  return total;
}
