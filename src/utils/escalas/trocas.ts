import { deMinutos, diferencaDias, paraMinutos, somarDias } from './tempo';
import { Turno } from './tipos';

/**
 * O que cada tipo de pedido faz com a escala. Funções puras: recebem os turnos e devolvem as mudanças
 * (ou o motivo de não ser possível), para validar no pedido e aplicar na aprovação com a mesma regra.
 *
 *  - TURNO:         os dois trabalham no mesmo dia e trocam de turno (horário e setor).
 *  - DIA:           U trabalha em A e folga em B; C folga em A e trabalha em B. Depois: U folga em A e assume B; C assume A e folga em B.
 *  - SUBSTITUICAO:  U trabalha em A e C folga em A. Depois: C cobre o turno de U e U folga.
 *  - FOLGA:         U trabalha em A e pede para folgar.
 *  - AUSENCIA:      U passa a constar como ausente em A (e até a data final, se houver).
 *  - HORARIO:       U trabalha em A e pede outro horário.
 */

export type TipoPedido = 'HORARIO' | 'TURNO' | 'DIA' | 'FOLGA' | 'SUBSTITUICAO' | 'AUSENCIA';

export interface PedidoDeTroca {
  tipo: TipoPedido;
  solicitanteId: string;
  destinatarioId: string | null;
  dataOrigem: string;
  dataDestino: string | null;
  inicioDesejado: string | null;
  fimDesejado: string | null;
  motivo?: string | null;
}

export interface MudancaDeTurno {
  usuarioId: string;
  data: string;
  antes: Turno | null;
  depois: Turno;
}

export type ResultadoTroca = { ok: true; mudancas: MudancaDeTurno[] } | { ok: false; motivo: string };

const achar = (turnos: Turno[], usuarioId: string, data: string) => turnos.find((t) => t.usuarioId === usuarioId && t.data === data) ?? null;
const fmt = (d: string) => d.split('-').reverse().slice(0, 2).join('/');

function comoFolga(usuarioId: string, data: string, observacao: string): Turno {
  return { usuarioId, data, tipo: 'FOLGA', inicio: null, fim: null, intervaloInicio: null, intervaloFim: null, setor: null, funcao: null, cobrindoUsuarioId: null, reforco: false, modeloNome: null, origem: 'TROCA', observacao };
}

function assumindo(de: Turno, usuarioId: string, data: string, cobrindo: string | null, observacao: string): Turno {
  return { ...de, usuarioId, data, cobrindoUsuarioId: cobrindo, funcao: cobrindo ? 'SUBSTITUTO' : de.funcao, origem: 'TROCA', observacao };
}

export function aplicarPedido(pedido: PedidoDeTroca, turnos: Turno[], nomes: (id: string) => string = () => 'colega'): ResultadoTroca {
  const { tipo, solicitanteId: u, destinatarioId: c, dataOrigem: a, dataDestino: b } = pedido;
  const meuA = achar(turnos, u, a);
  const trabalhaEmA = meuA?.tipo === 'TRABALHO';
  const nomeC = c ? nomes(c) : '';

  switch (tipo) {
    case 'FOLGA': {
      if (!trabalhaEmA) return { ok: false, motivo: `Você não está escalado(a) para trabalhar em ${fmt(a)}.` };
      return { ok: true, mudancas: [{ usuarioId: u, data: a, antes: meuA, depois: comoFolga(u, a, 'Folga aprovada') }] };
    }
    case 'AUSENCIA': {
      const fim = b ?? a;
      if (fim < a) return { ok: false, motivo: 'A data final não pode ser antes da inicial.' };
      if (diferencaDias(a, fim) > 30) return { ok: false, motivo: 'Uma ausência pode ter no máximo 31 dias por pedido.' };
      const mudancas: MudancaDeTurno[] = [];
      for (let i = 0; i <= diferencaDias(a, fim); i++) {
        const data = somarDias(a, i);
        const atual = achar(turnos, u, data);
        if (!atual) continue; // fora da escala publicada
        mudancas.push({ usuarioId: u, data, antes: atual, depois: { ...comoFolga(u, data, pedido.motivo ?? 'Ausência aprovada'), tipo: 'AUSENCIA' } });
      }
      if (mudancas.length === 0) return { ok: false, motivo: 'Nenhum desses dias está na escala publicada.' };
      return { ok: true, mudancas };
    }
    case 'HORARIO': {
      if (!trabalhaEmA || !meuA) return { ok: false, motivo: `Você não está escalado(a) para trabalhar em ${fmt(a)}.` };
      if (!pedido.inicioDesejado || !pedido.fimDesejado) return { ok: false, motivo: 'Informe o horário desejado.' };
      const ini = paraMinutos(pedido.inicioDesejado);
      const fim = paraMinutos(pedido.fimDesejado);
      if (fim <= ini) return { ok: false, motivo: 'O fim precisa ser depois do início.' };
      let pausaIni = meuA.intervaloInicio;
      let pausaFim = meuA.intervaloFim;
      if (pausaIni && pausaFim) {
        const dentro = paraMinutos(pausaIni) > ini && paraMinutos(pausaFim) < fim;
        if (!dentro) {
          const duracao = paraMinutos(pausaFim) - paraMinutos(pausaIni);
          const inicioPausa = Math.round((ini + (fim - ini - duracao) / 2) / 30) * 30;
          pausaIni = deMinutos(inicioPausa);
          pausaFim = deMinutos(inicioPausa + duracao);
        }
      }
      return { ok: true, mudancas: [{ usuarioId: u, data: a, antes: meuA, depois: { ...meuA, inicio: pedido.inicioDesejado, fim: pedido.fimDesejado, intervaloInicio: pausaIni, intervaloFim: pausaFim, modeloNome: null, origem: 'TROCA', observacao: 'Horário alterado a pedido' } }] };
    }
    case 'TURNO': {
      if (!c) return { ok: false, motivo: 'Escolha o colega.' };
      const dele = achar(turnos, c, a);
      if (!trabalhaEmA || !meuA) return { ok: false, motivo: `Você não está escalado(a) para trabalhar em ${fmt(a)}.` };
      if (dele?.tipo !== 'TRABALHO') return { ok: false, motivo: `${nomeC} não trabalha em ${fmt(a)}; para isso peça uma substituição.` };
      return {
        ok: true,
        mudancas: [
          { usuarioId: u, data: a, antes: meuA, depois: { ...dele, usuarioId: u, data: a, origem: 'TROCA', cobrindoUsuarioId: null, observacao: `Troca de turno com ${nomeC}` } },
          { usuarioId: c, data: a, antes: dele, depois: { ...meuA, usuarioId: c, data: a, origem: 'TROCA', cobrindoUsuarioId: null, observacao: 'Troca de turno' } },
        ],
      };
    }
    case 'SUBSTITUICAO': {
      if (!c) return { ok: false, motivo: 'Escolha o colega.' };
      const dele = achar(turnos, c, a);
      if (!trabalhaEmA || !meuA) return { ok: false, motivo: `Você não está escalado(a) para trabalhar em ${fmt(a)}.` };
      if (dele?.tipo !== 'FOLGA') return { ok: false, motivo: `${nomeC} não está de folga em ${fmt(a)}.` };
      return {
        ok: true,
        mudancas: [
          { usuarioId: u, data: a, antes: meuA, depois: comoFolga(u, a, `Cobertura por ${nomeC}`) },
          { usuarioId: c, data: a, antes: dele, depois: assumindo(meuA, c, a, u, 'Cobertura aprovada') },
        ],
      };
    }
    case 'DIA': {
      if (!c || !b) return { ok: false, motivo: 'Escolha o colega e o outro dia.' };
      if (a === b) return { ok: false, motivo: 'Os dois dias precisam ser diferentes.' };
      const meuB = achar(turnos, u, b);
      const deleA = achar(turnos, c, a);
      const deleB = achar(turnos, c, b);
      if (!trabalhaEmA || !meuA) return { ok: false, motivo: `Você não está escalado(a) para trabalhar em ${fmt(a)}.` };
      if (meuB?.tipo !== 'FOLGA') return { ok: false, motivo: `Você não está de folga em ${fmt(b)}.` };
      if (deleA?.tipo !== 'FOLGA') return { ok: false, motivo: `${nomeC} não está de folga em ${fmt(a)}.` };
      if (deleB?.tipo !== 'TRABALHO') return { ok: false, motivo: `${nomeC} não trabalha em ${fmt(b)}.` };
      return {
        ok: true,
        mudancas: [
          { usuarioId: u, data: a, antes: meuA, depois: comoFolga(u, a, `Troca de dia com ${nomeC}`) },
          { usuarioId: u, data: b, antes: meuB, depois: assumindo(deleB, u, b, null, `Troca de dia com ${nomeC}`) },
          { usuarioId: c, data: a, antes: deleA, depois: assumindo(meuA, c, a, null, 'Troca de dia') },
          { usuarioId: c, data: b, antes: deleB, depois: comoFolga(c, b, 'Troca de dia') },
        ],
      };
    }
    default:
      return { ok: false, motivo: 'Tipo de pedido desconhecido.' };
  }
}

/** A escala como ficaria depois das mudanças (sem alterar a original). */
export function comMudancas(turnos: Turno[], mudancas: MudancaDeTurno[]): Turno[] {
  const chaves = new Map(mudancas.map((m) => [`${m.usuarioId}|${m.data}`, m.depois]));
  const resultado = turnos.map((t) => chaves.get(`${t.usuarioId}|${t.data}`) ?? t);
  const existentes = new Set(turnos.map((t) => `${t.usuarioId}|${t.data}`));
  for (const [chave, t] of chaves) if (!existentes.has(chave)) resultado.push(t);
  return resultado;
}
