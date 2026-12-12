import { diaBloqueado, indisponibilidadeQueBate } from './restricoes';
import { diaFechado, perfilDoDia, faixasDoDia, extraDeReforcoNaHora, horaAberta, minimoNaHora, MINUTOS_POR_SLOT, presencaDosTurnos, PresencaPorSetor, SLOTS_POR_DIA, slotsDeTrabalho } from './cobertura';
import { datasDoPeriodo, deMinutos, diaDaSemana, diferencaDias, paraMinutos, segundaDaSemana, somarDias } from './tempo';
import { minutosTrabalhados } from './validador';
import { ESTAGIO_MAX_DIA_MIN, ESTAGIO_MAX_SEMANA_MIN } from './modelos';
import { ConfigEscala, ModeloTurno, PerfilColaborador, RegrasTrabalhistas, SETORES, Setor, Turno } from './tipos';

/**
 * Gerador automático de escalas.
 *
 * Em duas etapas, sempre determinísticas (mesma entrada → mesma escala):
 *  1. FOLGAS: semana a semana, escolhe os dias de folga de cada pessoa respeitando o modelo (5x2, 6x1,
 *     12x36 ou personalizado), as folgas fixas cadastradas, o máximo de dias seguidos e deixando gente
 *     suficiente em cada setor.
 *  2. HORÁRIOS: dia a dia, escolhe para cada pessoa escalada uma janela (início, fim e pausa) e um setor.
 *     É uma busca local: parte de uma escolha gulosa e a refina algumas vezes, sempre buscando menos horas
 *     abaixo do mínimo, depois mais reforço no pico, depois menos gente sobrando.
 *
 * O que já foi editado à mão (turnos `fixos`) nunca é alterado — só entra na conta.
 */

export interface EntradaGerador {
  inicio: string;
  fim: string;
  perfis: PerfilColaborador[];
  modelos: ModeloTurno[];
  config: ConfigEscala;
  /** Lançamentos que devem ser mantidos como estão (edições manuais, trocas, ausências, folgas travadas). */
  fixos: Turno[];
  /** Turnos dos dias imediatamente anteriores ao período, para o descanso e a sequência de dias. */
  anteriores?: Turno[];
  /**
   * Quantos domingos e feriados cada pessoa trabalhou no histórico recente (usuarioId → total). É o que mantém o rodízio
   * justo de um mês para o outro: quem trabalhou mais fica com a folga dos próximos domingos. Ausente = ninguém tem histórico.
   */
  historicoEspeciais?: Record<string, number>;
}

const PESO_FALTA = 1000;
const PESO_DESEJO = 20;
const PESO_EXCESSO = 6;
const CUSTO_SETOR_EXTRA = 25;
const CUSTO_SUBSTITUTO = 60;
/** O substituto imediato é o primeiro a cobrir Entregas: sai mais barato que qualquer outro substituto. */
const CUSTO_SUBSTITUTO_IMEDIATO = 10;
const CUSTO_DESVIO_POR_MEIA_HORA = 3;
const BONUS_MODELO = 2;
const CUSTO_REPETIR = 2;
/** Por meia hora em que dois colaboradores estão no intervalo ao mesmo tempo: o almoço da equipe tem que ser escalonado. */
const CUSTO_ALMOCO_JUNTO = 500;
/** Soma extra quando dois intervalos começam exatamente na mesma hora. */
const CUSTO_MESMO_INICIO = 500;
const PASSADAS_REFINO = 6;
/** Custo por meia hora acima da carga contratual da semana. */
const CUSTO_HORA_EXTRA_POR_MEIA_HORA = 8;
/** Por domingo/feriado a mais que a média da equipe no histórico: quanto a folga nesses dias fica mais barata para a pessoa. */
const PESO_RODIZIO = 8;
/** O histórico pesa no máximo isto (em domingos acima/abaixo da média), para um mês atípico não dominar a decisão. */
const TETO_RODIZIO = 3;
/** Entregas no pico vale mais que o balcão: falta de entregador é pedido parado na porta. */
const PESO_SETOR: Record<Setor, number> = { ENTREGAS: 1.5, WHATSAPP: 1.2, BALCAO: 1 };

const arred30 = (min: number) => Math.round(min / MINUTOS_POR_SLOT) * MINUTOS_POR_SLOT;
const teto30 = (min: number) => Math.ceil(min / MINUTOS_POR_SLOT) * MINUTOS_POR_SLOT;

export function setorHabilitado(p: PerfilColaborador, setor: Setor): boolean {
  if (setor === p.setorPrincipal || p.setoresExtras.includes(setor)) return true;
  return setor === 'ENTREGAS' && p.podeSubstituirEntrega && p.substitutoAtivo;
}

/**
 * Domingo e feriado têm horário fixo de 9h para todos. Quem tem "horário livre" no cadastro escapa disso, e o estagiário
 * também: o teto dele é 6h por dia (Lei do Estágio), então faz o dia na medida da carga, dentro do funcionamento.
 */
function livreNoDomingoDe(p: PerfilColaborador): boolean {
  return p.horarioLivreDomingo === true || p.modelo === 'ESTAGIO';
}

function folgasPorSemana(p: PerfilColaborador): number {
  switch (p.modelo) {
    case 'CINCO_DOIS':
      return 2;
    case 'SEIS_UM':
      return 1;
    case 'PERSONALIZADO':
    case 'ESTAGIO':
      return Math.max(0, Math.min(7, 7 - (p.diasTrabalhoSemana ?? 5)));
    default:
      return 0;
  }
}

/** Minutos líquidos (sem intervalo) que a pessoa deve trabalhar num dia comum. */
function alvoLiquido(p: PerfilColaborador, regras: RegrasTrabalhistas): number {
  if (p.modelo === 'DOZE_TRINTA_SEIS') return 11 * 60;
  const dias = 7 - folgasPorSemana(p);
  return Math.min(p.modelo === 'ESTAGIO' ? ESTAGIO_MAX_DIA_MIN : regras.jornadaMaximaDiariaMin, Math.round(p.cargaSemanalMin / Math.max(1, dias)));
}

/** Quem passa de 4h de trabalho tem a hora de descanso inteira (a CLT pede só 15 min até 6h, mas a loja dá 1h em todos os casos). */
function intervaloExigido(liquido: number, p: PerfilColaborador, regras: RegrasTrabalhistas): number {
  // estagiário: a Lei do Estágio não fixa intervalo; usa-se o curto (15 min), por analogia ao art. 71, §1º da CLT. O gerente pode mudar no cadastro.
  if (p.modelo === 'ESTAGIO') return liquido > 4 * 60 ? (p.intervaloMin ?? regras.intervaloCurtoMin) : 0;
  if (liquido > 4 * 60) return Math.max(regras.intervaloLongoMin, p.intervaloMin ?? 0);
  return 0;
}

interface Janela {
  inicio: number;
  fim: number;
  pausaIni: number | null;
  pausaFim: number | null;
  modelo: string | null;
}

interface Candidato extends Janela {
  setor: Setor;
  liquido: number;
  custoPessoal: number;
  slots: number[];
  assinatura: string;
}

/** Onde o intervalo pode cair (de meia em meia hora): quanto mais opções, mais fácil escalonar o almoço da equipe. */
function posicoesDePausa(ini: number, fim: number, duracao: number): number[] {
  const lo = teto30(ini + 180);
  const hi = fim - 180 - duracao;
  if (hi < lo) return [arred30(ini + (fim - ini - duracao) / 2)];
  const todas: number[] = [];
  for (let p = lo; p <= hi; p += MINUTOS_POR_SLOT) todas.push(p);
  const MAX = 8;
  if (todas.length <= MAX) return todas;
  const passo = (todas.length - 1) / (MAX - 1);
  return Array.from({ length: MAX }, (_, i) => todas[Math.round(i * passo)]);
}

/** Meias horas (0–47) que o intervalo ocupa. */
function slotsDaPausa(pausaIni: number | null, pausaFim: number | null): number[] {
  if (pausaIni === null || pausaFim === null) return [];
  const slots: number[] = [];
  for (let s = Math.floor(pausaIni / MINUTOS_POR_SLOT); s < Math.ceil(pausaFim / MINUTOS_POR_SLOT); s++) slots.push(s);
  return slots;
}

/**
 * Domingo com horário partido (duas faixas, ex.: 08–12 e 15–20): é um horário FIXO para todos que trabalham,
 * qualquer que seja o horário da semana: entra na abertura, sai para o almoço na lacuna e volta para o resto.
 * Devolve null quando o domingo não tem exatamente duas faixas (aí vale a regra comum).
 */
export function domingoFixo(config: ConfigEscala): { inicio: number; fim: number; pausaIni: number; pausaFim: number; liquido: number } | null {
  const faixas = config.funcionamento.domingo.map((f) => ({ ini: paraMinutos(f.inicio), fim: paraMinutos(f.fim) })).sort((a, b) => a.ini - b.ini);
  if (faixas.length !== 2 || faixas[1].ini <= faixas[0].fim) return null;
  const [a, b] = faixas;
  return { inicio: a.ini, fim: b.fim, pausaIni: a.fim, pausaFim: b.ini, liquido: b.fim - a.ini - (b.ini - a.fim) };
}

/**
 * Janelas possíveis do dia respeitando o cadastro: sem horários em que a pessoa declarou não ter disponibilidade e,
 * quando ela tem horário de almoço fixo, preferindo as janelas que o usam (se nenhuma servir, o almoço volta a ser livre
 * em vez de deixar a pessoa sem escala: a conferência avisa que saiu do combinado).
 */
function janelasDoDia(p: PerfilColaborador, data: string, modelos: ModeloTurno[], config: ConfigEscala, alvo: number): Janela[] {
  const todas = janelasBase(p, data, modelos, config, alvo).filter((j) => !indisponibilidadeQueBate(p, data, j.inicio, j.fim));
  if (!p.intervaloInicioFixo || perfilDoDia(data) === 'domingo') return todas;
  const fixa = paraMinutos(p.intervaloInicioFixo);
  const comAlmocoFixo = todas.filter((j) => j.pausaIni === fixa);
  return comAlmocoFixo.length > 0 ? comAlmocoFixo : todas;
}

/** Todas as janelas de horário possíveis para a pessoa naquele dia (ainda sem setor). `alvo` é o líquido desejado no dia. */
function janelasBase(p: PerfilColaborador, data: string, modelos: ModeloTurno[], config: ConfigEscala, alvo: number): Janela[] {
  const regras = config.regras;
  const faixas = faixasDoDia(config, data).map((f) => ({ ini: paraMinutos(f.inicio), fim: paraMinutos(f.fim) }));
  if (faixas.length === 0) return [];
  const abertura = Math.min(...faixas.map((f) => f.ini));
  const fechamento = Math.max(...faixas.map((f) => f.fim));
  const dow = diaDaSemana(data);
  const janelas: Janela[] = [];
  const vistos = new Set<string>();
  const nomeDoModelo = (ini: number, fim: number) => modelos.find((m) => m.ativo && paraMinutos(m.inicio) === ini && paraMinutos(m.fim) === fim)?.nome ?? null;

  const adicionar = (ini: number, fim: number, duracaoPausa: number, pausaIni: number | null, modelo: string | null) => {
    const chave = `${ini}-${fim}-${pausaIni}`;
    if (vistos.has(chave) || fim <= ini) return;
    vistos.add(chave);
    janelas.push({ inicio: ini, fim, pausaIni, pausaFim: pausaIni === null ? null : pausaIni + duracaoPausa, modelo: modelo ?? nomeDoModelo(ini, fim) });
  };

  /** Janela com intervalo de `duracao` em várias posições (ou na lacuna entre faixas, quando for o caso). */
  const comPausas = (ini: number, fim: number, duracao: number, modelo: string | null) => {
    if (duracao <= 0) return adicionar(ini, fim, 0, null, modelo);
    const lacuna = faixas.length > 1 ? faixas.slice(1).map((f, i) => ({ de: faixas[i].fim, ate: f.ini })).find((l) => l.ate - l.de === duracao && ini <= l.de && fim >= l.ate) : undefined;
    if (lacuna) return adicionar(ini, fim, duracao, lacuna.de, modelo);
    posicoesDePausa(ini, fim, duracao).forEach((pos) => adicionar(ini, fim, duracao, pos, modelo));
  };

  // domingo e feriado: horário fixo para todos
  // (quem tem "horário livre no domingo/feriado" no cadastro escapa disso e usa qualquer horário dentro do funcionamento)
  const livreNoDomingo = perfilDoDia(data) === 'domingo' && livreNoDomingoDe(p);
  if (perfilDoDia(data) === 'domingo' && !livreNoDomingo) {
    const fixo = domingoFixo(config);
    if (fixo) return [{ inicio: fixo.inicio, fim: fixo.fim, pausaIni: fixo.pausaIni, pausaFim: fixo.pausaFim, modelo: nomeDoModelo(fixo.inicio, fixo.fim) }];
  }

  if (p.horarioFixo && p.horarioHabitual && !livreNoDomingo) {
    const ini = paraMinutos(p.horarioHabitual.inicio);
    const fim = paraMinutos(p.horarioHabitual.fim);
    comPausas(ini, fim, p.intervaloMin ?? intervaloExigido(fim - ini, p, regras), null);
    return janelas;
  }

  for (const m of modelos) {
    if (!m.ativo || (m.dias.length > 0 && !m.dias.includes(dow))) continue;
    const ini = paraMinutos(m.inicio);
    const fim = paraMinutos(m.fim);
    // o modelo só entra se render o dia que a pessoa precisa fazer (ex.: 5x2 de 42h = 8h24 por dia); um turno de
    // 7h20 deixaria a semana abaixo da carga. Fora disso, as janelas abaixo são montadas na medida do alvo.
    if (!p.horarioFixo && p.modelo !== 'DOZE_TRINTA_SEIS' && Math.abs(fim - ini - m.intervaloMin - alvo) > 15) continue;
    comPausas(ini, fim, m.intervaloMin, m.nome);
  }

  if (faixas.length === 1) {
    const liquido = alvo;
    const pausa = intervaloExigido(liquido, p, regras);
    const bruto = liquido + pausa;
    if (fechamento - abertura <= bruto) {
      comPausas(abertura, fechamento, pausa, null);
    } else {
      for (let ini = abertura; ini + bruto <= fechamento; ini += MINUTOS_POR_SLOT) comPausas(ini, ini + bruto, pausa, null);
      comPausas(fechamento - bruto, fechamento, pausa, null);
    }
  } else {
    // dia com horário partido (domingo): cada bloco sozinho, ou o dia todo com o intervalo na lacuna
    // (quem tem horário livre faz o dia na medida da carga, não só um bloco: a carga diária é a mesma de qualquer dia)
    if (!livreNoDomingo) for (const f of faixas) comPausas(f.ini, f.fim, intervaloExigido(f.fim - f.ini, p, regras), null);
    const lacunas = faixas.slice(1).reduce((acc, f, i) => acc + (f.ini - faixas[i].fim), 0);
    const liquidoDia = fechamento - abertura - lacunas;
    if (liquidoDia <= regras.jornadaMaximaDiariaMin && lacunas > 0) comPausas(abertura, fechamento, lacunas, null);
    if (livreNoDomingo) {
      // horário livre: começa e termina em qualquer ponto do funcionamento, com o líquido do dia, e usa a lacuna entre as faixas como intervalo
      for (let ini = abertura; ini < fechamento; ini += MINUTOS_POR_SLOT) {
        if (!faixas.some((f) => ini >= f.ini && ini < f.fim)) continue;
        for (let fimJ = ini + MINUTOS_POR_SLOT; fimJ <= fechamento; fimJ += MINUTOS_POR_SLOT) {
          if (!faixas.some((f) => fimJ > f.ini && fimJ <= f.fim)) continue;
          const lacunasNoMeio = faixas.slice(1).map((f, i) => ({ de: faixas[i].fim, ate: f.ini })).filter((l) => l.de >= ini && l.ate <= fimJ);
          if (lacunasNoMeio.length > 1) continue;
          const pausa = lacunasNoMeio[0] ? lacunasNoMeio[0].ate - lacunasNoMeio[0].de : intervaloExigido(fimJ - ini, p, regras);
          const liquido = fimJ - ini - pausa;
          if (Math.abs(liquido - alvo) <= 15 && liquido <= regras.jornadaMaximaDiariaMin) comPausas(ini, fimJ, pausa, null);
        }
      }
    }
  }
  return janelas;
}

interface Contexto {
  historicoEspeciais: Record<string, number>;
  datas: string[];
  config: ConfigEscala;
  perfis: PerfilColaborador[];
  modelos: ModeloTurno[];
}

const chaveDia = (usuarioId: string, data: string) => `${usuarioId}|${data}`;

// ------------------------------------------------------------------ folgas

function pico(config: ConfigEscala, data: string, setor: Setor): number {
  let maior = 0;
  for (let h = 0; h < 24; h++) maior = Math.max(maior, minimoNaHora(config, data, setor, h));
  return maior;
}

/** Soma dos mínimos hora a hora: quantas horas-pessoa o setor precisa no dia. */
function horasNecessarias(config: ConfigEscala, data: string, setor: Setor): number {
  let total = 0;
  for (let h = 0; h < 24; h++) total += minimoNaHora(config, data, setor, h);
  return total;
}

const HORAS_POR_PESSOA_NO_DIA = 8;

/**
 * Quantas horas de loja uma pessoa cobre no dia. Domingo (e feriado) tem horário fixo e uma pessoa só cobre o
 * dia aberto inteiro (08–12 e 15–20 = 9h líquidas); contar 8h aqui fazia o planejador exigir 2 pessoas por setor
 * no domingo e deixar quase todo mundo escalado nele.
 */
function horasPorPessoaNoDia(config: ConfigEscala, data: string): number {
  const dom = perfilDoDia(data) === 'domingo' ? domingoFixo(config) : null;
  return dom ? Math.max(HORAS_POR_PESSOA_NO_DIA, dom.liquido / 60) : HORAS_POR_PESSOA_NO_DIA;
}

function planejarFolgas(ctx: Contexto, fixosPorDia: Map<string, Turno>, anteriores: Turno[]): Map<string, Set<string>> {
  const { datas, config, perfis } = ctx;
  const folga = new Map<string, Set<string>>(); // data -> quem está sem trabalhar
  const marcar = (data: string, usuarioId: string) => {
    if (!folga.has(data)) folga.set(data, new Set());
    folga.get(data)!.add(usuarioId);
  };

  const ultimaFolga = new Map<string, string>();
  for (const t of anteriores) if (t.tipo !== 'TRABALHO' && (!ultimaFolga.has(t.usuarioId) || ultimaFolga.get(t.usuarioId)! < t.data)) ultimaFolga.set(t.usuarioId, t.data);
  const domingosFolgados = new Map<string, number>();
  /** Folgas em domingo OU feriado neste período (a contagem do rodízio); `domingosFolgados` segue só com domingos, como o custo sempre usou. */
  const especiaisFolgados = new Map<string, number>();
  const contarFolga = (id: string, data: string) => {
    if (diaDaSemana(data) === 0) domingosFolgados.set(id, (domingosFolgados.get(id) ?? 0) + 1);
    if (perfilDoDia(data) === 'domingo') especiaisFolgados.set(id, (especiaisFolgados.get(id) ?? 0) + 1);
  };
  const ehEspecial = (data: string) => perfilDoDia(data) === 'domingo';
  // Rodízio: quem trabalhou mais domingos/feriados nos últimos meses fica com a folga dos próximos. A média é só de quem
  // PODE trabalhar nesses dias (quem não trabalha aos domingos não entra na conta, senão puxaria todo mundo para cima).
  const podemEspeciais = perfis.filter((p) => p.trabalhaDomingo !== false || p.trabalhaFeriado !== false);
  const historico = (id: string) => ctx.historicoEspeciais[id] ?? 0;
  const mediaHistorico = podemEspeciais.length > 0 ? podemEspeciais.reduce((acc, p) => acc + historico(p.usuarioId), 0) / podemEspeciais.length : 0;
  const acimaDaMedia = (id: string) => Math.max(-TETO_RODIZIO, Math.min(TETO_RODIZIO, historico(id) - mediaHistorico));

  // fixos que já são folga/ausência
  for (const [chave, t] of fixosPorDia) {
    if (t.tipo !== 'TRABALHO') marcar(t.data, chave.split('|')[0]);
  }

  const ordemSetor = (s: Setor) => (s === 'ENTREGAS' ? 0 : s === 'WHATSAPP' ? 1 : 2);
  // entregadores primeiro, depois o substituto imediato (que precisa enxergar as folgas deles), depois o resto
  const prioridade = (p: PerfilColaborador) => (p.setorPrincipal === 'ENTREGAS' ? 0 : p.substitutoImediato ? 1 : 2);
  const ordenados = [...perfis].sort((a, b) => prioridade(a) - prioridade(b) || ordemSetor(a.setorPrincipal) - ordemSetor(b.setorPrincipal) || a.nome.localeCompare(b.nome, 'pt-BR'));
  const imediato = perfis.find((p) => p.substitutoImediato);
  const entregadores = perfis.filter((p) => p.setorPrincipal === 'ENTREGAS' && p.usuarioId !== imediato?.usuarioId);

  // 12x36: alterna os dias; metade da equipe em cada fase
  const doze = ordenados.filter((p) => p.modelo === 'DOZE_TRINTA_SEIS');
  doze.forEach((p, i) => {
    for (const data of datas) {
      if (fixosPorDia.has(chaveDia(p.usuarioId, data))) continue;
      const dias = diferencaDias('1970-01-01', data);
      if ((dias + i) % 2 !== 0) marcar(data, p.usuarioId);
    }
  });

  const capazes = (setor: Setor) => ordenados.filter((p) => setorHabilitado(p, setor));
  const semanas = new Map<string, string[]>();
  for (const data of datas) {
    const chave = segundaDaSemana(data);
    semanas.set(chave, [...(semanas.get(chave) ?? []), data]);
  }

  const custoDoDia = (data: string, usuarioId: string): number => {
    const dow = diaDaSemana(data);
    const jaFolgam = folga.get(data)?.size ?? 0;
    // espalha as folgas; o domingo não leva peso extra: a falta de gente é cobrada abaixo, pelo que o dia realmente exige
    let custo = 10 * jaFolgam * (dow === 6 ? 1.4 : 1);
    const horasPorPessoa = horasPorPessoaNoDia(config, data);
    let horasDoDia = 0;
    for (const setor of SETORES) {
      const necessario = pico(config, data, setor);
      if (necessario === 0) continue;
      const disponiveis = capazes(setor).filter((p) => p.usuarioId !== usuarioId && !folga.get(data)?.has(p.usuarioId)).length;
      if (disponiveis < necessario) custo += PESO_FALTA * (necessario - disponiveis);
      // além de ter alguém, tem que ter gente para as horas do dia (um entregador sozinho não cobre 14h)
      horasDoDia += horasNecessarias(config, data, setor);
      const pessoasParaAsHoras = Math.ceil(horasNecessarias(config, data, setor) / horasPorPessoa);
      if (disponiveis < pessoasParaAsHoras) custo += 40 * (pessoasParaAsHoras - disponiveis);
    }
    // cabeça total do dia: uma pessoa só está em um setor por vez, então os setores somam
    const pessoasNoTotal = Math.ceil(horasDoDia / horasPorPessoa);
    if (pessoasNoTotal > 0) {
      const presentes = perfis.filter((p) => p.usuarioId !== usuarioId && !folga.get(data)?.has(p.usuarioId)).length;
      if (presentes < pessoasNoTotal) custo += 40 * (pessoasNoTotal - presentes);
      // domingo só precisa do mínimo (o dia aberto é curto e o horário é fixo): enquanto sobrar gente além dele, a folga cabe aqui
      else if (perfilDoDia(data) === 'domingo') custo -= 14 + 10 * jaFolgam;
    }
    if (dow === 0) custo += 6 * (domingosFolgados.get(usuarioId) ?? 0);
    if (ehEspecial(data)) custo -= PESO_RODIZIO * acimaDaMedia(usuarioId);
    // o substituto imediato nunca folga no dia em que um entregador está fora (e vice-versa): a loja não pode ficar sem entregador
    if (imediato && entregadores.length > 0) {
      const quemFolga = folga.get(data);
      if (usuarioId === imediato.usuarioId && entregadores.some((e) => quemFolga?.has(e.usuarioId))) custo += PESO_FALTA * 3;
      if (entregadores.some((e) => e.usuarioId === usuarioId) && quemFolga?.has(imediato.usuarioId)) custo += PESO_FALTA * 3;
    }
    return custo;
  };

  for (const [, diasDaSemana] of semanas) {
    // Em cada semana, quem mais acumulou domingos/feriados (histórico + os já trabalhados neste período) escolhe a folga
    // primeiro: as folgas de domingo são poucas, e quem escolhe antes fica com elas. A ordem entre grupos (entregadores,
    // substituto imediato, resto) e setores continua a mesma; o acúmulo só desempata dentro de cada grupo.
    const comHistorico = Object.keys(ctx.historicoEspeciais).length > 0;
    const acumulado = (p: PerfilColaborador) => (comHistorico ? historico(p.usuarioId) - (especiaisFolgados.get(p.usuarioId) ?? 0) : 0);
    const ordemDaSemana = [...ordenados].sort((a, b) => prioridade(a) - prioridade(b) || ordemSetor(a.setorPrincipal) - ordemSetor(b.setorPrincipal) || acumulado(b) - acumulado(a) || a.nome.localeCompare(b.nome, 'pt-BR'));
    for (const p of ordemDaSemana) {
      if (p.modelo === 'DOZE_TRINTA_SEIS') continue;
      // Folga fixa cadastrada é regra, não preferência: nunca se escala a pessoa nesses dias, mesmo que as fixas passem
      // da cota de folgas da semana (ex.: estagiário que só trabalha seg–sex marca sáb e dom). A cota só decide as
      // folgas que ELA escolhe, e conta as fixas.
      for (const d of diasDaSemana) {
        if (!diaBloqueado(p, d) || fixosPorDia.has(chaveDia(p.usuarioId, d)) || folga.get(d)?.has(p.usuarioId) || diaFechado(config, d)) continue;
        if (imediato?.usuarioId === p.usuarioId && entregadores.some((e) => folga.get(d)?.has(e.usuarioId))) continue;
        marcar(d, p.usuarioId);
        contarFolga(p.usuarioId, d);
      }
      const quota = Math.round((folgasPorSemana(p) * diasDaSemana.length) / 7);
      const jaFolga = diasDaSemana.filter((d) => folga.get(d)?.has(p.usuarioId)).length;
      // loja fechada num dia que já era folga cadastrada da pessoa: é uma das folgas da semana (não gera uma terceira). Fechar num dia comum de trabalho não conta como folga.
      const folgaNoFechado = diasDaSemana.filter((d) => diaFechado(config, d) && diaBloqueado(p, d) && !folga.get(d)?.has(p.usuarioId) && !fixosPorDia.has(chaveDia(p.usuarioId, d))).length;
      let faltam = quota - jaFolga - folgaNoFechado;
      // dia de loja fechada já é dia sem trabalho para todos: a folga da semana continua valendo e vai para um dia aberto
      const livres = diasDaSemana.filter((d) => !fixosPorDia.has(chaveDia(p.usuarioId, d)) && !folga.get(d)?.has(p.usuarioId) && !diaFechado(config, d));
      if (faltam <= 0 || livres.length === 0) {
        diasDaSemana.filter((d) => folga.get(d)?.has(p.usuarioId)).forEach((d) => ultimaFolga.set(p.usuarioId, d));
        continue;
      }
      faltam = Math.min(faltam, livres.length);

      // as folgas fixas já foram marcadas acima; aqui só entram as que faltam para completar a cota
      if (faltam > 0) {
        const candidatos = livres;
        const combos = combinacoes(candidatos, Math.min(faltam, candidatos.length));
        const maxSeguidos = config.regras.maxDiasConsecutivos;
        const anterior = diasDaSemana
          .filter((d) => folga.get(d)?.has(p.usuarioId))
          .concat(ultimaFolga.has(p.usuarioId) ? [ultimaFolga.get(p.usuarioId)!] : [])
          .sort();
        let melhor: { custo: number; dias: string[] } | null = null;
        let melhorSemRegra: { custo: number; dias: string[] } | null = null;
        for (const combo of combos) {
          let custo = combo.reduce((acc, d) => acc + custoDoDia(d, p.usuarioId), 0);
          if (combo.length === 2 && diferencaDias(combo[0], combo[1]) === 1) custo -= 8;
          const todas = [...anterior, ...combo].sort();
          // folga de um dia emendada na folga da semana anterior (ex.: domingo + segunda + terça) vira 3 dias parados: evita
          let seguidas = 1;
          for (let i = 1; i < todas.length; i++) {
            seguidas = diferencaDias(todas[i - 1], todas[i]) === 1 ? seguidas + 1 : 1;
            if (seguidas >= 3) {
              custo += 30;
              break;
            }
          }
          if (!melhorSemRegra || custo < melhorSemRegra.custo) melhorSemRegra = { custo, dias: combo };
          // sequência de trabalho entre a folga anterior e a primeira do combo
          let ok = true;
          for (let i = 1; i < todas.length; i++) if (diferencaDias(todas[i - 1], todas[i]) - 1 > maxSeguidos) ok = false;
          if (ok && (!melhor || custo < melhor.custo)) melhor = { custo, dias: combo };
        }
        const escolhido = melhor ?? melhorSemRegra;
        for (const d of escolhido?.dias ?? []) {
          marcar(d, p.usuarioId);
          contarFolga(p.usuarioId, d);
        }
      }
      diasDaSemana.filter((d) => folga.get(d)?.has(p.usuarioId)).forEach((d) => ultimaFolga.set(p.usuarioId, d));
    }
  }
  return folga;
}

function combinacoes<T>(itens: T[], k: number): T[][] {
  if (k <= 0) return [[]];
  const resultado: T[][] = [];
  const base = [...itens];
  const rec = (inicio: number, atual: T[]) => {
    if (atual.length === k) {
      resultado.push([...atual]);
      return;
    }
    for (let i = inicio; i < base.length; i++) {
      atual.push(base[i]);
      rec(i + 1, atual);
      atual.pop();
    }
  };
  rec(0, []);
  return resultado;
}

// ---------------------------------------------------------------- horários

interface AlvosDoDia {
  minimo: Record<Setor, number[]>;
  desejado: Record<Setor, number[]>;
  aberto: boolean[];
}

function alvosDoDia(config: ConfigEscala, data: string): AlvosDoDia {
  const minimo = { BALCAO: [] as number[], WHATSAPP: [] as number[], ENTREGAS: [] as number[] };
  const desejado = { BALCAO: [] as number[], WHATSAPP: [] as number[], ENTREGAS: [] as number[] };
  const aberto: boolean[] = [];
  for (let s = 0; s < SLOTS_POR_DIA; s++) {
    const hora = Math.floor(s / 2);
    aberto.push(horaAberta(config, data, hora));
    for (const setor of SETORES) {
      const m = minimoNaHora(config, data, setor, hora);
      minimo[setor].push(m);
      desejado[setor].push(m + (m > 0 ? extraDeReforcoNaHora(config, data, setor, hora) : 0));
    }
  }
  return { minimo, desejado, aberto };
}

function custoCobertura(presenca: PresencaPorSetor, alvos: AlvosDoDia): number {
  let custo = 0;
  for (const setor of SETORES) {
    for (let s = 0; s < SLOTS_POR_DIA; s++) {
      const p = presenca[setor][s];
      if (!alvos.aberto[s]) {
        custo += p * PESO_FALTA;
        continue;
      }
      const min = alvos.minimo[setor][s];
      const des = alvos.desejado[setor][s];
      if (p < min) custo += (min - p) * PESO_FALTA * PESO_SETOR[setor];
      if (p < des) custo += (des - p) * PESO_DESEJO * PESO_SETOR[setor];
      else if (p > des) custo += (p - des) * PESO_EXCESSO;
    }
  }
  return custo;
}

function aplicar(presenca: PresencaPorSetor, c: Candidato, sinal: 1 | -1) {
  for (const s of c.slots) presenca[c.setor][s] += sinal;
}

export function gerarEscala(entrada: EntradaGerador): Turno[] {
  const { inicio, fim, config, modelos } = entrada;
  const perfis = entrada.perfis.filter((p) => p.ativo);
  const datas = datasDoPeriodo(inicio, fim);
  const regras = config.regras;
  const ctx: Contexto = { datas, config, perfis, modelos, historicoEspeciais: entrada.historicoEspeciais ?? {} };

  const fixosPorDia = new Map<string, Turno>();
  for (const t of entrada.fixos) if (t.data >= inicio && t.data <= fim) fixosPorDia.set(chaveDia(t.usuarioId, t.data), t);

  const anteriores = entrada.anteriores ?? [];
  const ultimoTrabalho = new Map<string, { data: string; fim: number }>();
  for (const t of [...anteriores].sort((a, b) => a.data.localeCompare(b.data))) {
    if (t.tipo === 'TRABALHO' && t.fim) ultimoTrabalho.set(t.usuarioId, { data: t.data, fim: paraMinutos(t.fim) });
  }

  // minutos já comprometidos por pessoa em cada semana (segunda a domingo): fixos do período e dias anteriores
  const minutosNaSemana = new Map<string, number>();
  const somarSemana = (t: Turno) => {
    const chave = `${t.usuarioId}|${segundaDaSemana(t.data)}`;
    minutosNaSemana.set(chave, (minutosNaSemana.get(chave) ?? 0) + minutosTrabalhados(t));
  };
  anteriores.forEach(somarSemana);
  fixosPorDia.forEach(somarSemana);

  const folga = planejarFolgas(ctx, fixosPorDia, anteriores);

  /**
   * Dias de horário fixo (domingos e feriados nacionais) que ainda vêm depois de `data` na mesma semana e em que a
   * pessoa trabalha: horas ainda não somadas na semana (`reservado`) e as já somadas por serem lançamentos fixos (`contado`).
   * Null = nenhum.
   */
  const fixosPorVir = (p: PerfilColaborador, data: string): { reservado: number; contado: number } | null => {
    const dom = domingoFixo(config);
    if (!dom || perfilDoDia(data) === 'domingo' || livreNoDomingoDe(p)) return null;
    const segunda = segundaDaSemana(data);
    let reservado = 0;
    let contado = 0;
    let achou = false;
    for (let i = 0; i < 7; i++) {
      const d = somarDias(segunda, i);
      if (d <= data || d > fim || perfilDoDia(d) !== 'domingo' || diaFechado(config, d)) continue;
      const fixo = fixosPorDia.get(chaveDia(p.usuarioId, d));
      if (fixo) {
        if (fixo.tipo === 'TRABALHO') {
          contado += minutosTrabalhados(fixo);
          achou = true;
        }
        continue;
      }
      if (folga.get(d)?.has(p.usuarioId)) continue;
      reservado += dom.liquido;
      achou = true;
    }
    return achou ? { reservado, contado } : null;
  };

  /**
   * Quanto a pessoa deve trabalhar (líquido) num dia. Quem trabalha no domingo ou em feriado faz o horário fixo desses
   * dias (9h, com almoço de 3h); a diferença sai dos outros dias da mesma semana, para a semana fechar na carga
   * contratual. O alvo se ajusta dia a dia (o que já foi trabalhado e as horas reservadas saem da carga e o resto é
   * dividido pelos dias comuns que faltam), mas nunca passa do dia comum: compensar não pode alongar o dia.
   */
  const alvoDoDia = (p: PerfilColaborador, data: string): number => {
    const base = alvoLiquido(p, regras);
    if (p.modelo === 'DOZE_TRINTA_SEIS' || p.horarioFixo) return base;
    const fixos = fixosPorVir(p, data);
    if (!fixos) return base;
    const segunda = segundaDaSemana(data);
    const jaFeito = minutosNaSemana.get(`${p.usuarioId}|${segunda}`) ?? 0;
    const restante = p.cargaSemanalMin - jaFeito - fixos.reservado;
    let diasRestantes = 0;
    for (let i = 0; i < 7; i++) {
      const d = somarDias(segunda, i);
      if (d < data || d > fim || perfilDoDia(d) === 'domingo' || diaFechado(config, d) || fixosPorDia.has(chaveDia(p.usuarioId, d)) || folga.get(d)?.has(p.usuarioId)) continue;
      diasRestantes++;
    }
    if (diasRestantes === 0) return base;
    return Math.min(base, Math.max(0, Math.round(restante / diasRestantes)));
  };
  const usos = new Map<string, number>();
  const resultado: Turno[] = [];
  const ordemSetor = (s: Setor) => (s === 'ENTREGAS' ? 0 : s === 'WHATSAPP' ? 1 : 2);
  const ordenados = [...perfis].sort((a, b) => ordemSetor(a.setorPrincipal) - ordemSetor(b.setorPrincipal) || a.nome.localeCompare(b.nome, 'pt-BR'));

  for (const data of datas) {
    const alvos = alvosDoDia(config, data);
    const amanha = somarDias(data, 1);
    const turnosFixosDoDia: Turno[] = [];
    const livres: PerfilColaborador[] = [];

    for (const p of ordenados) {
      const fixo = fixosPorDia.get(chaveDia(p.usuarioId, data));
      if (fixo) {
        turnosFixosDoDia.push(fixo);
        resultado.push(fixo);
        if (fixo.tipo === 'TRABALHO' && fixo.fim) ultimoTrabalho.set(p.usuarioId, { data, fim: paraMinutos(fixo.fim) });
      } else if (folga.get(data)?.has(p.usuarioId)) {
        resultado.push(turnoDeFolga(p.usuarioId, data));
      } else {
        livres.push(p);
      }
    }

    const presenca = presencaDosTurnos(turnosFixosDoDia);

    const candidatosDe = (p: PerfilColaborador): Candidato[] => {
      const alvo = alvoDoDia(p, data);
      const setores: Setor[] = [p.setorPrincipal, ...p.setoresExtras.filter((s) => s !== p.setorPrincipal)];
      if (p.podeSubstituirEntrega && p.substitutoAtivo && !setores.includes('ENTREGAS')) setores.push('ENTREGAS');
      const janelas = janelasDoDia(p, data, modelos, config, alvo);
      const ultimo = ultimoTrabalho.get(p.usuarioId);
      const proximoFixo = fixosPorDia.get(chaveDia(p.usuarioId, amanha));
      const descansoMin = regras.descansoMinimoHoras * 60;

      // o domingo ainda por vir (fixo) já ocupa parte da semana: os outros dias não podem gastar essas horas
      const reservaFixos = fixosPorVir(p, data)?.reservado ?? 0;
      const acumulado = (minutosNaSemana.get(`${p.usuarioId}|${segundaDaSemana(data)}`) ?? 0) + reservaFixos;
      const todos: Candidato[] = [];
      for (const j of janelas) {
        const liquido = j.fim - j.inicio - (j.pausaIni !== null && j.pausaFim !== null ? j.pausaFim - j.pausaIni : 0);
        for (const setor of setores) {
          const custoSetor = setor === p.setorPrincipal ? 0 : p.setoresExtras.includes(setor) ? CUSTO_SETOR_EXTRA : p.substitutoImediato ? CUSTO_SUBSTITUTO_IMEDIATO : CUSTO_SUBSTITUTO;
          const desvio = p.horarioFixo ? 0 : (Math.abs(liquido - alvo) / MINUTOS_POR_SLOT) * CUSTO_DESVIO_POR_MEIA_HORA;
          todos.push({
            ...j,
            setor,
            liquido,
            custoPessoal: custoSetor + desvio - (j.modelo ? BONUS_MODELO : 0) + (Math.max(0, acumulado + liquido - p.cargaSemanalMin) / MINUTOS_POR_SLOT) * CUSTO_HORA_EXTRA_POR_MEIA_HORA,
            slots: slotsDeTrabalho({ inicio: deMinutos(j.inicio), fim: deMinutos(j.fim), intervaloInicio: j.pausaIni === null ? null : deMinutos(j.pausaIni), intervaloFim: j.pausaFim === null ? null : deMinutos(j.pausaFim) }),
            assinatura: `${j.inicio}-${j.fim}-${setor}`,
          });
        }
      }
      const respeitaDescanso = (c: Candidato) => {
        if (ultimo && diferencaDias(ultimo.data, data) === 1 && 1440 - ultimo.fim + c.inicio < descansoMin) return false;
        if (proximoFixo?.tipo === 'TRABALHO' && proximoFixo.inicio && 1440 - c.fim + paraMinutos(proximoFixo.inicio) < descansoMin) return false;
        return true;
      };
      const limiteSemana = p.modelo === 'ESTAGIO' ? ESTAGIO_MAX_SEMANA_MIN : regras.jornadaMaximaSemanalMin;
      const cabeNaSemana = (c: Candidato) => p.modelo === 'DOZE_TRINTA_SEIS' || acumulado + c.liquido <= limiteSemana;
      const validos = todos.filter((c) => respeitaDescanso(c) && cabeNaSemana(c));
      const soDescanso = todos.filter(respeitaDescanso);
      return validos.length > 0 ? validos : soDescanso.length > 0 ? soDescanso : todos;
    };

    const candidatos = new Map<string, Candidato[]>(livres.map((p) => [p.usuarioId, candidatosDe(p)]));
    const escolha = new Map<string, Candidato>();

    // domingo e feriado têm intervalo fixo para todos: aí não há como escalonar
    const escalonaAlmoco = perfilDoDia(data) !== 'domingo';
    const pausasDosOutros = (excluir: string): number[] => {
      const ocupadas = new Array<number>(SLOTS_POR_DIA).fill(0);
      if (!escalonaAlmoco) return ocupadas;
      for (const t of turnosFixosDoDia) {
        if (t.tipo !== 'TRABALHO' || !t.intervaloInicio || !t.intervaloFim) continue;
        for (const sl of slotsDaPausa(paraMinutos(t.intervaloInicio), paraMinutos(t.intervaloFim))) ocupadas[sl]++;
      }
      for (const [id, c] of escolha) {
        if (id === excluir) continue;
        for (const sl of slotsDaPausa(c.pausaIni, c.pausaFim)) ocupadas[sl]++;
      }
      return ocupadas;
    };

    const iniciosDosOutros = (excluir: string): Set<number> => {
      const inicios = new Set<number>();
      if (!escalonaAlmoco) return inicios;
      for (const t of turnosFixosDoDia) if (t.tipo === 'TRABALHO' && t.intervaloInicio) inicios.add(paraMinutos(t.intervaloInicio));
      for (const [id, c] of escolha) if (id !== excluir && c.pausaIni !== null) inicios.add(c.pausaIni);
      return inicios;
    };

    const melhorPara = (p: PerfilColaborador): Candidato | null => {
      let melhor: Candidato | null = null;
      let melhorCusto = Infinity;
      const ocupadas = pausasDosOutros(p.usuarioId);
      const inicios = iniciosDosOutros(p.usuarioId);
      for (const c of candidatos.get(p.usuarioId) ?? []) {
        aplicar(presenca, c, 1);
        const juntos = slotsDaPausa(c.pausaIni, c.pausaFim).reduce((acc, sl) => acc + ocupadas[sl], 0);
        const mesmoInicio = c.pausaIni !== null && inicios.has(c.pausaIni) ? CUSTO_MESMO_INICIO : 0;
        const custo = custoCobertura(presenca, alvos) + c.custoPessoal + juntos * CUSTO_ALMOCO_JUNTO + mesmoInicio + (usos.get(`${p.usuarioId}|${c.assinatura}`) ?? 0) * CUSTO_REPETIR;
        aplicar(presenca, c, -1);
        if (custo < melhorCusto) {
          melhorCusto = custo;
          melhor = c;
        }
      }
      return melhor;
    };

    for (const p of livres) {
      const c = melhorPara(p);
      if (c) {
        escolha.set(p.usuarioId, c);
        aplicar(presenca, c, 1);
      }
    }
    for (let passada = 0; passada < PASSADAS_REFINO; passada++) {
      let mudou = false;
      for (const p of livres) {
        const atual = escolha.get(p.usuarioId);
        if (atual) aplicar(presenca, atual, -1);
        const novo = melhorPara(p);
        if (novo) {
          aplicar(presenca, novo, 1);
          if (novo !== atual) mudou = true;
          escolha.set(p.usuarioId, novo);
        }
      }
      if (!mudou) break;
    }

    const entregadoresDeFolga = ordenados.filter((p) => p.setorPrincipal === 'ENTREGAS' && folga.get(data)?.has(p.usuarioId));
    for (const p of livres) {
      const c = escolha.get(p.usuarioId);
      if (!c) {
        resultado.push(turnoDeFolga(p.usuarioId, data, diaFechado(config, data) ? 'Loja fechada neste dia.' : 'Sem horário disponível: restrições do cadastro.'));
        continue;
      }
      usos.set(`${p.usuarioId}|${c.assinatura}`, (usos.get(`${p.usuarioId}|${c.assinatura}`) ?? 0) + 1);
      const semanaChave = `${p.usuarioId}|${segundaDaSemana(data)}`;
      minutosNaSemana.set(semanaChave, (minutosNaSemana.get(semanaChave) ?? 0) + c.liquido);
      ultimoTrabalho.set(p.usuarioId, { data, fim: c.fim });
      const foraDaFuncao = c.setor !== p.setorPrincipal && c.setor === 'ENTREGAS';
      const cobrindo = foraDaFuncao ? entregadoresDeFolga[0]?.usuarioId ?? null : null;
      resultado.push({
        usuarioId: p.usuarioId,
        data,
        tipo: 'TRABALHO',
        inicio: deMinutos(c.inicio),
        fim: deMinutos(c.fim),
        intervaloInicio: c.pausaIni === null ? null : deMinutos(c.pausaIni),
        intervaloFim: c.pausaFim === null ? null : deMinutos(c.pausaFim),
        setor: c.setor,
        funcao: foraDaFuncao ? (cobrindo ? 'SUBSTITUTO' : 'REFORCO') : null,
        cobrindoUsuarioId: cobrindo,
        reforco: foraDaFuncao,
        modeloNome: c.modelo,
        origem: 'AUTO',
        observacao: null,
      });
    }
  }
  return resultado.sort((a, b) => a.data.localeCompare(b.data) || a.usuarioId.localeCompare(b.usuarioId));
}

export function turnoDeFolga(usuarioId: string, data: string, observacao: string | null = null): Turno {
  return {
    usuarioId,
    data,
    tipo: 'FOLGA',
    inicio: null,
    fim: null,
    intervaloInicio: null,
    intervaloFim: null,
    setor: null,
    funcao: null,
    cobrindoUsuarioId: null,
    reforco: false,
    modeloNome: null,
    origem: 'AUTO',
    observacao,
  };
}
