/**
 * Regras de horário do envio em lote do Monitor Fiscal. Tudo no fuso de Recife (UTC−3, sem horário de verão), como o resto
 * do módulo: o dia e a hora vêm de um deslocamento fixo, sem depender do fuso do servidor.
 */

export const HORARIO_LOTE_PADRAO = '06:30';
export const REGEX_HORARIO = /^([01]\d|2[0-3]):[0-5]\d$/;

export const horarioValido = (horario: string) => REGEX_HORARIO.test(horario);

/** Dia de calendário em Recife (AAAA-MM-DD) do instante dado. */
export function diaEmRecife(instante: Date): string {
  return new Date(instante.getTime() - 3 * 3_600_000).toISOString().slice(0, 10);
}

function somarDias(dia: string, dias: number): string {
  return new Date(Date.parse(`${dia}T00:00:00Z`) + dias * 86_400_000).toISOString().slice(0, 10);
}

/** O instante em que `horario` (HH:MM em Recife) acontece no dia `dia` (AAAA-MM-DD em Recife). */
export function instanteDoHorario(dia: string, horario: string): Date {
  return new Date(`${dia}T${horario}:00-03:00`);
}

interface AgendaLote {
  horarioEnvioLote: string;
  ultimoLoteEm: Date | null;
}

/**
 * O lote de hoje já deveria ter rodado e ainda não rodou? Vale quando a hora configurada já passou hoje e o último lote
 * agendado foi ANTES dela (ou nunca houve). Se o gestor muda o horário para mais tarde no mesmo dia, o lote roda de novo no
 * novo horário; se muda para mais cedo depois de o lote já ter rodado, não repete.
 */
export function loteDevido(agenda: AgendaLote, agora: Date): boolean {
  const hoje = instanteDoHorario(diaEmRecife(agora), agenda.horarioEnvioLote);
  if (agora.getTime() < hoje.getTime()) return false;
  return !agenda.ultimoLoteEm || agenda.ultimoLoteEm.getTime() < hoje.getTime();
}

/** Quando o próximo lote agendado acontece: agora (se está devido), hoje mais tarde, ou amanhã. */
export function proximoLote(agenda: AgendaLote, agora: Date): Date {
  const dia = diaEmRecife(agora);
  const hoje = instanteDoHorario(dia, agenda.horarioEnvioLote);
  if (agora.getTime() < hoje.getTime()) return hoje;
  if (loteDevido(agenda, agora)) return agora;
  return instanteDoHorario(somarDias(dia, 1), agenda.horarioEnvioLote);
}
