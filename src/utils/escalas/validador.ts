import { calcularCobertura, horaAberta, perfilDoDia, slotsDeTrabalho } from './cobertura';
import { antesDaAdmissao, indisponibilidadeQueBate, motivoDoBloqueio } from './restricoes';
import { avisosDoModelo, ESTAGIO_MAX_DIA_MIN, ESTAGIO_MAX_SEMANA_MIN } from './modelos';
import { datasDoPeriodo, diaDaSemana, diferencaDias, paraMinutos, segundaDaSemana, somarDias } from './tempo';
import { Conflito, ConfigEscala, PerfilColaborador, ROTULO_SETOR_CURTO, SETORES, Turno } from './tipos';

/** Minutos trabalhados no turno (descontado o intervalo). */
export function minutosTrabalhados(t: Pick<Turno, 'tipo' | 'inicio' | 'fim' | 'intervaloInicio' | 'intervaloFim'>): number {
  if (t.tipo !== 'TRABALHO' || !t.inicio || !t.fim) return 0;
  let total = paraMinutos(t.fim) - paraMinutos(t.inicio);
  if (t.intervaloInicio && t.intervaloFim) total -= paraMinutos(t.intervaloFim) - paraMinutos(t.intervaloInicio);
  return Math.max(0, total);
}

export function minutosDeIntervalo(t: Pick<Turno, 'intervaloInicio' | 'intervaloFim'>): number {
  return t.intervaloInicio && t.intervaloFim ? Math.max(0, paraMinutos(t.intervaloFim) - paraMinutos(t.intervaloInicio)) : 0;
}

const fmtHora = (h: number) => `${String(h).padStart(2, '0')}h`;
const fmtData = (d: string) => d.split('-').reverse().slice(0, 2).join('/');
const fmtMin = (m: number) => `${Math.floor(m / 60)}h${m % 60 ? String(m % 60).padStart(2, '0') : ''}`;

export interface EntradaValidacao {
  inicio: string;
  fim: string;
  turnos: Turno[];
  perfis: PerfilColaborador[];
  config: ConfigEscala;
}

/**
 * Confere uma escala contra as regras configuradas e devolve tudo o que o gerente precisa ver antes de
 * publicar. Não bloqueia nada sozinha: quem decide o que fazer com os ERROS é o fluxo de publicação.
 */
export function validarEscala(entrada: EntradaValidacao): Conflito[] {
  const { inicio, fim, turnos, perfis, config } = entrada;
  const regras = config.regras;
  const conflitos: Conflito[] = [];
  const perfilDe = new Map(perfis.map((p) => [p.usuarioId, p]));
  const nomeDe = (id: string) => perfilDe.get(id)?.nome ?? 'Colaborador';

  const porPessoa = new Map<string, Turno[]>();
  for (const t of turnos) {
    const lista = porPessoa.get(t.usuarioId) ?? [];
    lista.push(t);
    porPessoa.set(t.usuarioId, lista);
  }

  for (const [usuarioId, lista] of porPessoa) {
    lista.sort((a, b) => a.data.localeCompare(b.data));
    const perfil = perfilDe.get(usuarioId);
    const nome = nomeDe(usuarioId);

    // duas linhas no mesmo dia para a mesma pessoa = função/horário simultâneos
    const vistos = new Set<string>();
    for (const t of lista) {
      if (vistos.has(t.data)) {
        conflitos.push({ tipo: 'SOBREPOSICAO', gravidade: 'ERRO', usuarioId, data: t.data, mensagem: `${nome} tem dois lançamentos em ${fmtData(t.data)}.` });
      }
      vistos.add(t.data);
    }

    // o modelo escolhido (5x2, 6x1, 12x36…) cabe nas regras trabalhistas? Um aviso por pessoa, sem data.
    if (perfil?.vinculo && ((perfil.vinculo === 'ESTAGIO') !== (perfil.modelo === 'ESTAGIO'))) {
      conflitos.push({
        tipo: 'VINCULO_INCONSISTENTE',
        gravidade: 'AVISO',
        usuarioId,
        mensagem: perfil.vinculo === 'ESTAGIO' ? `${nome} é estagiário(a) no cadastro, mas o modelo de escala não é Estágio: a Lei do Estágio (6h/dia e 30h/semana) não está sendo aplicada.` : `${nome} está no modelo Estágio, mas o vínculo cadastrado é ${perfil.vinculo}: confira o cadastro.`,
      });
    }
    if (perfil) {
      for (const mensagem of avisosDoModelo(perfil, regras)) conflitos.push({ tipo: 'MODELO_TRABALHISTA', gravidade: 'AVISO', usuarioId, mensagem });
    }

    let sequencia = 0;
    let anterior: Turno | null = null;
    for (const t of lista) {
      if (t.tipo !== 'TRABALHO') {
        sequencia = 0;
        anterior = t;
        continue;
      }
      const dia = fmtData(t.data);
      const ini = t.inicio ? paraMinutos(t.inicio) : NaN;
      const fimT = t.fim ? paraMinutos(t.fim) : NaN;

      if (perfil && !perfil.ativo) {
        conflitos.push({ tipo: 'COLABORADOR_INATIVO', gravidade: 'ERRO', usuarioId, data: t.data, mensagem: `${nome} está inativo(a) e foi escalado(a) em ${dia}.` });
      }

      if (!(fimT > ini)) {
        conflitos.push({ tipo: 'HORARIO_INVALIDO', gravidade: 'ERRO', usuarioId, data: t.data, mensagem: `${nome}: horário inválido em ${dia} (o fim precisa ser depois do início).` });
        anterior = t;
        continue;
      }
      if (t.intervaloInicio && t.intervaloFim) {
        const pi = paraMinutos(t.intervaloInicio);
        const pf = paraMinutos(t.intervaloFim);
        if (!(pf > pi) || pi < ini || pf > fimT) {
          conflitos.push({ tipo: 'HORARIO_INVALIDO', gravidade: 'ERRO', usuarioId, data: t.data, mensagem: `${nome}: o intervalo de ${dia} precisa estar dentro do turno.` });
        }
      }
      if (!t.setor) {
        conflitos.push({ tipo: 'HORARIO_INVALIDO', gravidade: 'ERRO', usuarioId, data: t.data, mensagem: `${nome}: falta o setor em ${dia}.` });
      }

      const liquido = minutosTrabalhados(t);
      // 12x36 é jornada especial: o dia pode ter 12h, compensadas pelas 36h de descanso
      // estagiário: teto de 6h por dia pela Lei do Estágio (art. 10)
      const limiteDia = perfil?.modelo === 'DOZE_TRINTA_SEIS' ? Math.max(regras.jornadaMaximaDiariaMin, 12 * 60) : perfil?.modelo === 'ESTAGIO' ? ESTAGIO_MAX_DIA_MIN : regras.jornadaMaximaDiariaMin;
      if (liquido > limiteDia) {
        conflitos.push({
          tipo: 'EXCESSO_HORAS_DIA',
          gravidade: 'ERRO',
          usuarioId,
          data: t.data,
          mensagem: `${nome} trabalha ${fmtMin(liquido)} em ${dia} (limite ${fmtMin(limiteDia)}${perfil?.modelo === 'ESTAGIO' ? ', Lei do Estágio' : ''}).`,
        });
      }

      const exigido = liquido > regras.jornadaParaIntervaloLongoMin ? regras.intervaloLongoMin : liquido > 4 * 60 ? regras.intervaloCurtoMin : 0;
      if (minutosDeIntervalo(t) < exigido) {
        conflitos.push({
          tipo: 'INTERVALO_INSUFICIENTE',
          gravidade: 'ERRO',
          usuarioId,
          data: t.data,
          mensagem: `${nome}: em ${dia} o intervalo é de ${minutosDeIntervalo(t)} min e o mínimo para ${fmtMin(liquido)} de trabalho é ${exigido} min.`,
        });
      }

      if (anterior && anterior.tipo === 'TRABALHO' && anterior.fim && t.inicio && diferencaDias(anterior.data, t.data) === 1) {
        const descanso = 24 * 60 - paraMinutos(anterior.fim) + paraMinutos(t.inicio);
        if (descanso < regras.descansoMinimoHoras * 60) {
          conflitos.push({
            tipo: 'DESCANSO_INSUFICIENTE',
            gravidade: 'ERRO',
            usuarioId,
            data: t.data,
            mensagem: `${nome} descansa só ${fmtMin(descanso)} entre ${fmtData(anterior.data)} e ${dia} (mínimo ${regras.descansoMinimoHoras}h).`,
          });
        }
      }

      sequencia = anterior && anterior.tipo === 'TRABALHO' && diferencaDias(anterior.data, t.data) === 1 ? sequencia + 1 : 1;
      if (sequencia === regras.maxDiasConsecutivos + 1) {
        conflitos.push({
          tipo: 'DIAS_CONSECUTIVOS',
          gravidade: 'ERRO',
          usuarioId,
          data: t.data,
          mensagem: `${nome} chega a ${sequencia} dias seguidos de trabalho em ${dia}, sem folga (máximo ${regras.maxDiasConsecutivos}).`,
        });
      }

      if (perfil && antesDaAdmissao(perfil, t.data)) {
        conflitos.push({ tipo: 'ANTES_DA_ADMISSAO', gravidade: 'ERRO', usuarioId, data: t.data, mensagem: `${nome} foi escalado(a) em ${dia}, antes da admissão (${fmtData(perfil.dataAdmissao!)}).` });
      }
      if (perfil && !perfil.diasFolga.includes(diaDaSemana(t.data))) {
        const bloqueio = motivoDoBloqueio(perfil, t.data);
        if (bloqueio) conflitos.push({ tipo: 'INDISPONIBILIDADE', gravidade: 'ERRO', usuarioId, data: t.data, mensagem: `${nome} foi escalado(a) em ${dia}, mas ${bloqueio}.` });
      }
      if (perfil) {
        const bate = indisponibilidadeQueBate(perfil, t.data, ini, fimT);
        if (bate) conflitos.push({ tipo: 'INDISPONIBILIDADE', gravidade: 'ERRO', usuarioId, data: t.data, mensagem: `${nome} foi escalado(a) em ${dia} (${t.inicio}–${t.fim}), dentro de um horário em que não tem disponibilidade (${bate.inicio}–${bate.fim}${bate.motivo ? ', ' + bate.motivo : ''}).` });
      }
      if (perfil?.intervaloInicioFixo && t.intervaloInicio && t.intervaloInicio !== perfil.intervaloInicioFixo && perfilDoDia(t.data) !== 'domingo') {
        conflitos.push({ tipo: 'INTERVALO_FORA_DO_CADASTRO', gravidade: 'AVISO', usuarioId, data: t.data, mensagem: `${nome}: o intervalo de ${dia} começa às ${t.intervaloInicio}, e o cadastro combina ${perfil.intervaloInicioFixo}.` });
      }

      if (perfil && perfil.diasFolga.includes(diaDaSemana(t.data))) {
        conflitos.push({ tipo: 'ESCALADO_NA_FOLGA', gravidade: 'AVISO', usuarioId, data: t.data, mensagem: `${nome} foi escalado(a) em ${dia}, que é dia de folga cadastrado.` });
      }

      if (t.setor && perfil) {
        const habilitado = t.setor === perfil.setorPrincipal || perfil.setoresExtras.includes(t.setor);
        const substituto = t.setor === 'ENTREGAS' && perfil.podeSubstituirEntrega;
        if (!habilitado && !substituto) {
          conflitos.push({ tipo: 'SETOR_NAO_HABILITADO', gravidade: 'AVISO', usuarioId, data: t.data, setor: t.setor, mensagem: `${nome} não está habilitado(a) para ${ROTULO_SETOR_CURTO[t.setor]} (${dia}).` });
        } else if (!habilitado && substituto && !perfil.substitutoAtivo) {
          conflitos.push({ tipo: 'SETOR_NAO_HABILITADO', gravidade: 'AVISO', usuarioId, data: t.data, setor: t.setor, mensagem: `${nome} cobre Entregas em ${dia}, mas a cobertura por substituto está desligada para essa pessoa.` });
        }
      }

      const fora = slotsDeTrabalho(t).some((s) => !horaAberta(config, t.data, Math.floor(s / 2)));
      if (fora) {
        conflitos.push({ tipo: 'FORA_DO_FUNCIONAMENTO', gravidade: 'AVISO', usuarioId, data: t.data, mensagem: `${nome}: o turno de ${dia} passa do horário de funcionamento da loja.` });
      }

      anterior = t;
    }

    // horas por semana (segunda a domingo)
    const semanas = new Map<string, Turno[]>();
    for (const t of lista) {
      const chave = segundaDaSemana(t.data);
      semanas.set(chave, [...(semanas.get(chave) ?? []), t]);
    }
    for (const [segunda, doTurnos] of semanas) {
      if (perfil?.modelo === 'DOZE_TRINTA_SEIS') break; // semanas alternam 36h/48h: a conta é a média, não cada semana
      const total = doTurnos.reduce((acc, t) => acc + minutosTrabalhados(t), 0);
      const semanaCompleta = segunda >= inicio && somarDias(segunda, 6) <= fim;
      const rotulo = `semana de ${fmtData(segunda)}`;
      const limiteSemana = perfil?.modelo === 'ESTAGIO' ? ESTAGIO_MAX_SEMANA_MIN : regras.jornadaMaximaSemanalMin;
      if (total > limiteSemana) {
        conflitos.push({ tipo: 'EXCESSO_HORAS_SEMANA', gravidade: 'ERRO', usuarioId, data: segunda, minutos: total, referenciaMin: limiteSemana, mensagem: `${nome} soma ${fmtMin(total)} na ${rotulo} (limite ${fmtMin(limiteSemana)}${perfil?.modelo === 'ESTAGIO' ? ', Lei do Estágio' : ''}).` });
      } else if (perfil && total > perfil.cargaSemanalMin + regras.toleranciaCargaMin) {
        conflitos.push({ tipo: 'EXCESSO_HORAS_SEMANA', gravidade: 'AVISO', usuarioId, data: segunda, minutos: total, referenciaMin: perfil.cargaSemanalMin, mensagem: `${nome} soma ${fmtMin(total)} na ${rotulo}, acima da carga contratual de ${fmtMin(perfil.cargaSemanalMin)}.` });
      } else if (perfil && semanaCompleta && total < perfil.cargaSemanalMin - regras.toleranciaCargaMin) {
        conflitos.push({ tipo: 'ABAIXO_CARGA', gravidade: 'INFO', usuarioId, data: segunda, minutos: total, referenciaMin: perfil.cargaSemanalMin, mensagem: `${nome} soma ${fmtMin(total)} na ${rotulo}, abaixo da carga contratual de ${fmtMin(perfil.cargaSemanalMin)}.` });
      }
    }
  }

  // o substituto imediato de Entregas não pode estar fora no mesmo dia que um entregador
  const imediato = perfis.find((p) => p.substitutoImediato && p.ativo);
  if (imediato) {
    const entregadores = perfis.filter((p) => p.ativo && p.setorPrincipal === 'ENTREGAS' && p.usuarioId !== imediato.usuarioId);
    const fora = new Set(turnos.filter((t) => t.tipo !== 'TRABALHO').map((t) => `${t.usuarioId}|${t.data}`));
    for (const data of datasDoPeriodo(inicio, fim)) {
      if (!fora.has(`${imediato.usuarioId}|${data}`)) continue;
      const juntos = entregadores.filter((e) => fora.has(`${e.usuarioId}|${data}`));
      if (juntos.length > 0) {
        conflitos.push({ tipo: 'SUBSTITUTO_SEM_COBERTURA', gravidade: 'AVISO', usuarioId: imediato.usuarioId, data, setor: 'ENTREGAS', mensagem: `${imediato.nome} (substituto imediato de Entregas) está fora em ${fmtData(data)}, o mesmo dia de ${juntos.map((e) => e.nome).join(' e ')}. Pode ficar sem entregador.` });
      }
    }
  }

  // almoço escalonado: ninguém deve estar no intervalo junto com outra pessoa (domingo e feriado têm intervalo fixo para todos)
  for (const data of datasDoPeriodo(inicio, fim)) {
    if (perfilDoDia(data) === 'domingo') continue;
    const comPausa = turnos.filter((t) => t.data === data && t.tipo === 'TRABALHO' && t.intervaloInicio && t.intervaloFim);
    const casos: string[] = [];
    for (let i = 0; i < comPausa.length; i++) {
      for (let j = i + 1; j < comPausa.length; j++) {
        const de = Math.max(paraMinutos(comPausa[i].intervaloInicio!), paraMinutos(comPausa[j].intervaloInicio!));
        const ate = Math.min(paraMinutos(comPausa[i].intervaloFim!), paraMinutos(comPausa[j].intervaloFim!));
        if (ate > de) casos.push(`${nomeDe(comPausa[i].usuarioId)} e ${nomeDe(comPausa[j].usuarioId)} (${String(Math.floor(de / 60)).padStart(2, '0')}:${String(de % 60).padStart(2, '0')} às ${String(Math.floor(ate / 60)).padStart(2, '0')}:${String(ate % 60).padStart(2, '0')})`);
      }
    }
    if (casos.length > 0) {
      const lista = casos.slice(0, 3).join('; ') + (casos.length > 3 ? ` e mais ${casos.length - 3}` : '');
      conflitos.push({ tipo: 'ALMOCO_SIMULTANEO', gravidade: 'AVISO', data, mensagem: `${fmtData(data)}: intervalos ao mesmo tempo: ${lista}.` });
    }
  }

  // cobertura: junta horas seguidas com o mesmo problema num só aviso
  const porData = new Map<string, Turno[]>();
  for (const t of turnos) porData.set(t.data, [...(porData.get(t.data) ?? []), t]);
  for (const data of datasDoPeriodo(inicio, fim)) {
    const cobertura = calcularCobertura(porData.get(data) ?? [], config, data);
    for (const setor of SETORES) {
      agruparHoras(cobertura.porSetor[setor], (h) => (h.status === 'FALTA' && h.presentes === 0 ? 'SEM' : h.status === 'FALTA' ? 'FALTA' : h.status === 'EXCESSO' && h.minimo > 0 ? 'EXCESSO' : null)).forEach(
        ({ chave, de, ate, pior, minimoMax }) => {
          const faixa = `${fmtHora(de)}–${fmtHora(ate)}`;
          if (chave === 'SEM') {
            conflitos.push({ tipo: 'SEM_COBERTURA', gravidade: 'ERRO', data, setor, deHora: de, ateHora: ate, falta: pior, exigido: minimoMax, mensagem: `${fmtData(data)}: ninguém em ${ROTULO_SETOR_CURTO[setor]} das ${faixa}.` });
          } else if (chave === 'FALTA') {
            conflitos.push({ tipo: 'COBERTURA_INSUFICIENTE', gravidade: 'ERRO', data, setor, deHora: de, ateHora: ate, falta: pior, exigido: minimoMax, mensagem: `${fmtData(data)}: ${ROTULO_SETOR_CURTO[setor]} abaixo do mínimo das ${faixa} (falta ${pior}).` });
          } else {
            conflitos.push({ tipo: 'EXCESSO_COBERTURA', gravidade: 'INFO', data, setor, deHora: de, ateHora: ate, mensagem: `${fmtData(data)}: ${ROTULO_SETOR_CURTO[setor]} com gente sobrando das ${faixa}.` });
          }
        },
      );
    }
  }

  const manuais = turnos.filter((t) => t.origem !== 'AUTO').length;
  if (manuais > 0) {
    conflitos.push({ tipo: 'EDICAO_MANUAL', gravidade: 'INFO', mensagem: `${manuais} lançamento(s) foram editados à mão (ou vieram de trocas) e são preservados ao gerar de novo.` });
  }

  const ordem = { ERRO: 0, AVISO: 1, INFO: 2 } as const;
  return conflitos.sort((a, b) => ordem[a.gravidade] - ordem[b.gravidade] || (a.data ?? '').localeCompare(b.data ?? ''));
}

interface GrupoHoras {
  chave: string;
  de: number;
  ate: number;
  pior: number;
  minimoMax: number;
}

function agruparHoras(horas: Array<{ hora: number; minimo: number; presentes: number }>, classifica: (h: any) => string | null): GrupoHoras[] {
  const grupos: GrupoHoras[] = [];
  let atual: GrupoHoras | null = null;
  for (const h of horas) {
    const chave = classifica(h);
    if (chave && atual && atual.chave === chave && atual.ate === h.hora) {
      atual.ate = h.hora + 1;
      atual.pior = Math.max(atual.pior, h.minimo - h.presentes);
      atual.minimoMax = Math.max(atual.minimoMax, h.minimo);
    } else if (chave) {
      atual = { chave, de: h.hora, ate: h.hora + 1, pior: h.minimo - h.presentes, minimoMax: h.minimo };
      grupos.push(atual);
    } else {
      atual = null;
    }
  }
  return grupos;
}

export function resumoDeConflitos(conflitos: Conflito[]) {
  return {
    erros: conflitos.filter((c) => c.gravidade === 'ERRO').length,
    avisos: conflitos.filter((c) => c.gravidade === 'AVISO').length,
    infos: conflitos.filter((c) => c.gravidade === 'INFO').length,
  };
}
