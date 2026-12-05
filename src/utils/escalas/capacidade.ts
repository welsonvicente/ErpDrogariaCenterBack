import { minimoNaHora } from './cobertura';
import { diasDoModelo } from './modelos';
import { datasDoPeriodo } from './tempo';
import { ConfigEscala, PerfilColaborador, ROTULO_SETOR_CURTO, SETORES, Setor } from './tipos';

/**
 * "A equipe dá conta?": antes de gerar qualquer escala, compara o que a loja EXIGE (mínimos por setor em
 * cada hora aberta) com o que a equipe cadastrada CONSEGUE entregar (carga semanal de cada pessoa, nos
 * setores em que ela pode atuar, descontando férias e afastamentos).
 *
 * É uma conferência de capacidade, não uma escala: se ela diz que não dá, nenhuma escala vai dar; se diz
 * que dá, o gerador ainda pode deixar buracos de horário (turnos não encaixam perfeitamente).
 */

export type VeredictoCapacidade = 'FOLGADA' | 'JUSTA' | 'INSUFICIENTE';

export interface AusenciaPeriodo {
  usuarioId: string;
  dataInicio: string;
  dataFim: string;
}

export interface EntradaCapacidade {
  inicio: string;
  fim: string;
  perfis: PerfilColaborador[];
  config: ConfigEscala;
  ausencias?: AusenciaPeriodo[];
}

export interface CapacidadeSetor {
  setor: Setor;
  /** Horas de presença que o setor exige no período (somando todas as pessoas). */
  demandaMin: number;
  /** Horas de quem pode atuar no setor (as mesmas pessoas também podem estar contadas em outro setor). */
  capacidadeMin: number;
  pessoas: number;
  /** Maior número de pessoas exigidas ao mesmo tempo em algum horário do período. */
  picoSimultaneo: number;
  /** Dias de trabalho de pessoas que o setor precisa no período vs. os que a equipe tem. */
  diasNecessarios: number;
  diasDisponiveis: number;
  veredicto: VeredictoCapacidade;
  /** Frase pronta para o gerente. */
  mensagem: string;
}

export interface CapacidadeEquipe {
  inicio: string;
  fim: string;
  dias: number;
  pessoas: number;
  demandaMin: number;
  capacidadeMin: number;
  /** Horas que ficam descobertas mesmo usando bem cada pessoa (0 = a conta fecha). */
  faltaMin: number;
  /** Quantas pessoas com carga média faltam para fechar a conta (arredondado para cima). */
  pessoasQueFaltam: number;
  veredicto: VeredictoCapacidade;
  resumo: string;
  setores: CapacidadeSetor[];
  /** Pontos de atenção em linguagem simples (setor dividido, férias, pico). */
  observacoes: string[];
}

/** Sobra mínima (em %) para a conta ser considerada folgada: escala de verdade precisa de margem para folgas e trocas. */
export const MARGEM_FOLGADA = 0.1;

const fmtH = (min: number) => {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`;
};
const plural = (n: number, um: string, varios: string) => (n === 1 ? `${n} ${um}` : `${n} ${varios}`);

/** Funções que a pessoa pode exercer: a principal, as extras e Entregas quando é substituta ativa. */
export function setoresDaPessoa(p: Pick<PerfilColaborador, 'setorPrincipal' | 'setoresExtras' | 'podeSubstituirEntrega' | 'substitutoAtivo'>): Setor[] {
  const lista: Setor[] = [p.setorPrincipal, ...p.setoresExtras.filter((s) => s !== p.setorPrincipal)];
  if (p.podeSubstituirEntrega && p.substitutoAtivo && !lista.includes('ENTREGAS')) lista.push('ENTREGAS');
  return lista;
}

/** Dias do período em que a pessoa está presente (fora férias, atestados e afastamentos cadastrados). */
function diasPresentes(usuarioId: string, datas: string[], ausencias: AusenciaPeriodo[]): number {
  const minhas = ausencias.filter((a) => a.usuarioId === usuarioId);
  if (minhas.length === 0) return datas.length;
  return datas.filter((d) => !minhas.some((a) => a.dataInicio <= d && a.dataFim >= d)).length;
}

function subconjuntos(): Setor[][] {
  const todos: Setor[][] = [];
  for (let mascara = 1; mascara < 1 << SETORES.length; mascara++) todos.push(SETORES.filter((_, i) => mascara & (1 << i)));
  return todos;
}

const rotuloLista = (setores: Setor[]) => setores.map((s) => ROTULO_SETOR_CURTO[s]).join(' + ');

export function analisarCapacidade(entrada: EntradaCapacidade): CapacidadeEquipe {
  const { inicio, fim, config } = entrada;
  const ausencias = entrada.ausencias ?? [];
  const datas = datasDoPeriodo(inicio, fim);
  const perfis = entrada.perfis.filter((p) => p.ativo);
  const semanas = datas.length / 7;
  const observacoes: string[] = [];

  // ---- o que a loja exige
  const demanda: Record<Setor, number> = { BALCAO: 0, WHATSAPP: 0, ENTREGAS: 0 };
  const pico: Record<Setor, number> = { BALCAO: 0, WHATSAPP: 0, ENTREGAS: 0 };
  const diasNecessarios: Record<Setor, number> = { BALCAO: 0, WHATSAPP: 0, ENTREGAS: 0 };
  for (const data of datas) {
    for (const setor of SETORES) {
      let doDia = 0;
      let picoDoDia = 0;
      for (let hora = 0; hora < 24; hora++) {
        const minimo = minimoNaHora(config, data, setor, hora);
        doDia += minimo * 60;
        picoDoDia = Math.max(picoDoDia, minimo);
      }
      demanda[setor] += doDia;
      pico[setor] = Math.max(pico[setor], picoDoDia);
      // num dia, ninguém trabalha mais que o limite diário: horas exigidas ÷ limite = pessoas distintas no mínimo
      diasNecessarios[setor] += Math.max(picoDoDia, doDia > 0 ? Math.ceil(doDia / config.regras.jornadaMaximaDiariaMin) : 0);
    }
  }

  // ---- o que a equipe entrega
  const capacidadeDe = (p: PerfilColaborador) => (p.cargaSemanalMin * diasPresentes(p.usuarioId, datas, ausencias)) / 7;
  const diasDe = (p: PerfilColaborador) => (diasDoModelo(p.modelo, p.diasTrabalhoSemana) * diasPresentes(p.usuarioId, datas, ausencias)) / 7;
  const habilitados = new Map(perfis.map((p) => [p.usuarioId, setoresDaPessoa(p)]));
  const podeAtuar = (p: PerfilColaborador, conjunto: Setor[]) => habilitados.get(p.usuarioId)!.some((s) => conjunto.includes(s));
  const capacidadeDoConjunto = (conjunto: Setor[]) => perfis.filter((p) => podeAtuar(p, conjunto)).reduce((acc, p) => acc + capacidadeDe(p), 0);
  const demandaDoConjunto = (conjunto: Setor[]) => conjunto.reduce((acc, s) => acc + demanda[s], 0);

  // ---- a conta fecha? Para cada grupo de setores, a demanda não pode passar da capacidade de quem atua em algum deles
  // (condição de Hall: é exatamente o que um fluxo máximo entre pessoas e setores diria, com 3 setores).
  let piorFalta = 0;
  let piorConjunto: Setor[] = [];
  let menorRazao = Infinity;
  for (const conjunto of subconjuntos()) {
    const d = demandaDoConjunto(conjunto);
    if (d <= 0) continue;
    const c = capacidadeDoConjunto(conjunto);
    if (d - c > piorFalta) {
      piorFalta = d - c;
      piorConjunto = conjunto;
    }
    menorRazao = Math.min(menorRazao, c / d);
  }
  const demandaTotal = SETORES.reduce((acc, s) => acc + demanda[s], 0);
  const capacidadeTotal = perfis.reduce((acc, p) => acc + capacidadeDe(p), 0);
  const faltaMin = Math.round(piorFalta);
  const cargaMedia = perfis.length > 0 ? perfis.reduce((acc, p) => acc + p.cargaSemanalMin, 0) / perfis.length : 42 * 60;
  const pessoasQueFaltam = faltaMin > 0 ? Math.max(1, Math.ceil(faltaMin / Math.max(1, semanas) / cargaMedia)) : 0;

  // ---- veredito por setor
  const setores: CapacidadeSetor[] = SETORES.map((setor) => {
    const quem = perfis.filter((p) => podeAtuar(p, [setor]));
    const capacidadeMin = Math.round(quem.reduce((acc, p) => acc + capacidadeDe(p), 0));
    const diasDisponiveis = Math.round(quem.reduce((acc, p) => acc + diasDe(p), 0) * 10) / 10;
    const faltaIsolada = demanda[setor] - capacidadeMin;
    const faltaDias = diasNecessarios[setor] - diasDisponiveis;
    const nesteGargalo = faltaMin > 0 && piorConjunto.includes(setor);
    let veredicto: VeredictoCapacidade = 'FOLGADA';
    let mensagem = '';
    const nome = ROTULO_SETOR_CURTO[setor];

    if (demanda[setor] === 0) {
      mensagem = `${nome}: nenhuma exigência de pessoas nesse período.`;
    } else if (quem.length === 0) {
      veredicto = 'INSUFICIENTE';
      mensagem = `${nome}: ninguém cadastrado pode atuar aqui, e a loja exige ${fmtH(demanda[setor])} de presença. Dê essa função a alguém na aba Equipe.`;
    } else if (faltaIsolada > 0) {
      veredicto = 'INSUFICIENTE';
      mensagem = `${nome}: a loja exige ${fmtH(demanda[setor])} de presença e as ${plural(quem.length, 'pessoa', 'pessoas')} que atuam aqui entregam ${fmtH(capacidadeMin)}. Faltam ${fmtH(Math.round(faltaIsolada))}.`;
    } else if (faltaDias > 0.05) {
      veredicto = 'INSUFICIENTE';
      mensagem = `${nome}: dá nas horas, mas faltam pessoas nos dias: são necessárias ${diasNecessarios[setor]} presenças (no máximo ${fmtH(config.regras.jornadaMaximaDiariaMin)} por pessoa) e a equipe tem cerca de ${diasDisponiveis} dias de trabalho.`;
    } else if (nesteGargalo) {
      veredicto = 'INSUFICIENTE';
      mensagem = `${nome}: sozinho dá, mas ${rotuloLista(piorConjunto)} dividem as mesmas pessoas. Juntos exigem ${fmtH(Math.round(demandaDoConjunto(piorConjunto)))} e a equipe entrega ${fmtH(Math.round(capacidadeDoConjunto(piorConjunto)))}.`;
    } else if (capacidadeMin < demanda[setor] * (1 + MARGEM_FOLGADA) || diasDisponiveis < diasNecessarios[setor] * (1 + MARGEM_FOLGADA)) {
      veredicto = 'JUSTA';
      mensagem = `${nome}: a conta fecha por pouco (exige ${fmtH(demanda[setor])}, a equipe entrega ${fmtH(capacidadeMin)}). Qualquer falta ou férias deixa o setor descoberto.`;
    } else {
      mensagem = `${nome}: tranquilo. Exige ${fmtH(demanda[setor])} e a equipe entrega ${fmtH(capacidadeMin)}.`;
    }
    return { setor, demandaMin: demanda[setor], capacidadeMin, pessoas: quem.length, picoSimultaneo: pico[setor], diasNecessarios: diasNecessarios[setor], diasDisponiveis, veredicto, mensagem };
  });

  // ---- veredito geral
  const algumInsuficiente = setores.some((s) => s.veredicto === 'INSUFICIENTE');
  const algumJusto = setores.some((s) => s.veredicto === 'JUSTA') || menorRazao < 1 + MARGEM_FOLGADA;
  const veredicto: VeredictoCapacidade = faltaMin > 0 || algumInsuficiente ? 'INSUFICIENTE' : algumJusto ? 'JUSTA' : 'FOLGADA';

  const ausentes = perfis.filter((p) => diasPresentes(p.usuarioId, datas, ausencias) < datas.length);
  if (ausentes.length > 0) {
    observacoes.push(
      `${ausentes.map((p) => `${p.nome} (${datas.length - diasPresentes(p.usuarioId, datas, ausencias)} dia(s) fora)`).join(', ')} ${ausentes.length === 1 ? 'tem' : 'têm'} férias/ausência no período e ${ausentes.length === 1 ? 'foi descontado(a)' : 'foram descontados'} da conta.`,
    );
  }
  const unicos = SETORES.filter((s) => demanda[s] > 0).filter((s) => perfis.filter((p) => podeAtuar(p, [s])).length === 1);
  for (const s of unicos) {
    const unico = perfis.find((p) => podeAtuar(p, [s]))!;
    observacoes.push(`${ROTULO_SETOR_CURTO[s]} depende só de ${unico.nome}: se faltar, o setor fica sem ninguém. Dê essa função a mais alguém.`);
  }
  const semPessoas = perfis.length === 0;

  let resumo: string;
  if (semPessoas) {
    resumo = 'Nenhum colaborador ativo cadastrado na escala. Cadastre a equipe na aba Equipe.';
  } else if (veredicto === 'INSUFICIENTE') {
    resumo =
      faltaMin > 0
        ? `A equipe não dá conta: a loja exige ${fmtH(Math.round(demandaTotal))} de presença no período e a equipe entrega ${fmtH(Math.round(capacidadeTotal))}. Faltam cerca de ${fmtH(faltaMin)} (aproximadamente ${plural(pessoasQueFaltam, 'pessoa', 'pessoas')} de ${fmtH(Math.round(cargaMedia))} por semana).`
        : 'A equipe não dá conta em algum setor, mesmo com as horas totais fechando. Veja os detalhes por setor.';
  } else if (veredicto === 'JUSTA') {
    resumo = `A equipe dá conta, mas por pouco: a loja exige ${fmtH(Math.round(demandaTotal))} e a equipe entrega ${fmtH(Math.round(capacidadeTotal))}. Com férias ou faltas vai faltar gente.`;
  } else {
    resumo = `A equipe dá conta com folga: a loja exige ${fmtH(Math.round(demandaTotal))} e a equipe entrega ${fmtH(Math.round(capacidadeTotal))}.`;
  }

  return { inicio, fim, dias: datas.length, pessoas: perfis.length, demandaMin: Math.round(demandaTotal), capacidadeMin: Math.round(capacidadeTotal), faltaMin, pessoasQueFaltam, veredicto, resumo, setores, observacoes };
}
