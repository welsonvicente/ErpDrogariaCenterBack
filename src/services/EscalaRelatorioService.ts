import { In } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import { Escala, EscalaHistorico, EscalaTroca, EscalaTurno } from '../models/Escala';
import { perfilDoDia } from '../utils/escalas/cobertura';
import { metricasDeCobertura } from '../utils/escalas/metricas';
import { datasDoPeriodo, diaDaSemana, paraMinutos, segundaDaSemana } from '../utils/escalas/tempo';
import { ROTULO_SETOR_CURTO, SETORES, Setor, Turno } from '../utils/escalas/tipos';
import { minutosTrabalhados } from '../utils/escalas/validador';
import { EscalaCadastroService } from './EscalaCadastroService';
import { EscalaService, turnoParaUtil } from './EscalaService';

export interface FiltrosRelatorio {
  inicio: string;
  fim: string;
  setor?: Setor;
  usuarioId?: string;
}

const fmtHoras = (min: number) => Math.round((min / 60) * 10) / 10;
export class EscalaRelatorioService {
  /** Relatório gerencial do período, a partir das escalas oficiais publicadas (simulações nunca entram). */
  static async gerar(organizacaoId: string, filtros: FiltrosRelatorio) {
    const { inicio, fim } = filtros;
    const datas = datasDoPeriodo(inicio, fim);
    const config = await EscalaCadastroService.obterConfig(organizacaoId);
    const escalas = await AppDataSource.getRepository(Escala)
      .createQueryBuilder('e')
      .where("e.organizacao_id = :organizacaoId AND e.simulacao = false AND e.status = 'PUBLICADA'", { organizacaoId })
      .andWhere('e.data_inicio <= :fim AND e.data_fim >= :inicio', { inicio, fim })
      .getMany();
    const ids = escalas.map((e) => e.id);
    const linhas = ids.length > 0 ? await AppDataSource.getRepository(EscalaTurno).find({ where: { escalaId: In(ids) } }) : [];
    const todos = linhas.filter((t) => t.data >= inicio && t.data <= fim).map(turnoParaUtil);

    const perfis = await EscalaCadastroService.carregarPerfis(organizacaoId, false);
    const nomes = new Map(perfis.map((p) => [p.usuarioId, p.nome]));
    const nomeDe = (id: string) => nomes.get(id) ?? 'Colaborador';
    // rodízio: domingos e feriados que cada pessoa já trabalhou ANTES do período (a janela do gerador), para comparar com o período
    const historicoEspeciais = await EscalaService.historicoEspeciais(organizacaoId, inicio, config);

    // filtros: pessoa e setor limitam o que é contado por colaborador; a cobertura sempre usa a escala inteira
    const doFiltro = todos.filter((t) => (!filtros.usuarioId || t.usuarioId === filtros.usuarioId) && (!filtros.setor || t.tipo !== 'TRABALHO' || t.setor === filtros.setor));

    const porPessoa = new Map<string, Turno[]>();
    for (const t of doFiltro) porPessoa.set(t.usuarioId, [...(porPessoa.get(t.usuarioId) ?? []), t]);

    const colaboradores = [...porPessoa.entries()]
      .map(([usuarioId, lista]) => {
        const perfil = perfis.find((p) => p.usuarioId === usuarioId);
        const semanas = new Map<string, number>();
        for (const t of lista) semanas.set(segundaDaSemana(t.data), (semanas.get(segundaDaSemana(t.data)) ?? 0) + minutosTrabalhados(t));
        const acima = perfil ? [...semanas.values()].reduce((acc, total) => acc + Math.max(0, total - perfil.cargaSemanalMin), 0) : 0;
        const trabalhados = lista.filter((t) => t.tipo === 'TRABALHO');
        return {
          usuarioId,
          nome: nomeDe(usuarioId),
          cargo: perfil?.cargo ?? '',
          horasTrabalhadas: fmtHoras(lista.reduce((acc, t) => acc + minutosTrabalhados(t), 0)),
          horasAcimaDaCarga: fmtHoras(acima),
          diasTrabalhados: trabalhados.length,
          folgas: lista.filter((t) => t.tipo === 'FOLGA').length,
          ausencias: lista.filter((t) => t.tipo === 'AUSENCIA').length,
          domingosTrabalhados: trabalhados.filter((t) => diaDaSemana(t.data) === 0).length,
          feriadosTrabalhados: trabalhados.filter((t) => diaDaSemana(t.data) !== 0 && perfilDoDia(t.data) === 'domingo').length,
          especiaisNoHistorico: historicoEspeciais[usuarioId] ?? 0,
          domingosDeFolga: lista.filter((t) => t.tipo !== 'TRABALHO' && diaDaSemana(t.data) === 0).length,
          comoSubstituto: trabalhados.filter((t) => t.funcao === 'SUBSTITUTO').length,
          comoReforco: trabalhados.filter((t) => t.funcao === 'REFORCO').length,
        };
      })
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));

    const metricas = metricasDeCobertura(todos, config, datas);
    const diasComFalta = metricas.diasComFalta
      .filter((d) => !filtros.setor || d.setor === filtros.setor)
      .map((d) => ({ ...d, setorNome: ROTULO_SETOR_CURTO[d.setor] }))
      .slice(0, 200);

    // distribuição de turnos
    const trabalhos = doFiltro.filter((t) => t.tipo === 'TRABALHO');
    const faixaDoDia = (t: Turno) => {
      const h = paraMinutos(t.inicio!) / 60;
      return h < 11 ? 'Manhã' : h < 15 ? 'Meio do dia' : 'Tarde/noite';
    };
    const contar = (chave: (t: Turno) => string) => {
      const mapa = new Map<string, number>();
      for (const t of trabalhos) mapa.set(chave(t), (mapa.get(chave(t)) ?? 0) + 1);
      return [...mapa.entries()].map(([nome, total]) => ({ nome, total })).sort((a, b) => b.total - a.total);
    };
    const distribuicao = {
      porModelo: contar((t) => t.modeloNome ?? 'Personalizado'),
      porPeriodoDoDia: contar(faixaDoDia),
      porSetor: contar((t) => ROTULO_SETOR_CURTO[t.setor as Setor] ?? '—'),
    };

    const substitutos = trabalhos
      .filter((t) => t.funcao === 'SUBSTITUTO' || t.funcao === 'REFORCO')
      .map((t) => ({ data: t.data, usuarioId: t.usuarioId, nome: nomeDe(t.usuarioId), funcao: t.funcao, setor: t.setor, inicio: t.inicio, fim: t.fim, cobrindoNome: t.cobrindoUsuarioId ? nomeDe(t.cobrindoUsuarioId) : null }))
      .sort((a, b) => a.data.localeCompare(b.data));

    const trocas = await AppDataSource.getRepository(EscalaTroca)
      .createQueryBuilder('t')
      .where('t.organizacao_id = :organizacaoId AND t.data_origem BETWEEN :inicio AND :fim', { organizacaoId, inicio, fim })
      .orderBy('t.criado_em', 'DESC')
      .getMany();
    const trocasFiltradas = trocas.filter((t) => !filtros.usuarioId || t.solicitanteId === filtros.usuarioId || t.destinatarioId === filtros.usuarioId);
    const contarPor = (campo: 'status' | 'tipo') => Object.entries(trocasFiltradas.reduce<Record<string, number>>((acc, t) => ({ ...acc, [t[campo]]: (acc[t[campo]] ?? 0) + 1 }), {})).map(([nome, total]) => ({ nome, total }));

    const historico = ids.length > 0 ? await AppDataSource.getRepository(EscalaHistorico).find({ where: { escalaId: In(ids), acao: In(['turno.editado', 'troca.aprovada', 'escala.publicada']) }, order: { criadoEm: 'DESC' }, take: 300 }) : [];
    const doPeriodo = historico.filter((h) => (!h.data || (h.data >= inicio && h.data <= fim)) && (!filtros.usuarioId || h.usuarioAlvoId === filtros.usuarioId || !h.usuarioAlvoId));

    const horasTotais = colaboradores.reduce((acc, c) => acc + c.horasTrabalhadas, 0);
    const setoresMetricas = (filtros.setor ? [filtros.setor] : SETORES).map((s) => ({ setor: s, setorNome: ROTULO_SETOR_CURTO[s], ...metricas.porSetor[s] }));

    return {
      periodo: { inicio, fim, dias: datas.length },
      filtros,
      escalas: escalas.map((e) => ({ id: e.id, nome: e.nome, dataInicio: e.dataInicio, dataFim: e.dataFim, versao: e.versao })),
      totais: {
        colaboradores: colaboradores.length,
        horasTrabalhadas: Math.round(horasTotais * 10) / 10,
        folgas: colaboradores.reduce((acc, c) => acc + c.folgas, 0),
        diasComFalta: new Set(diasComFalta.map((d) => d.data)).size,
        horasDeReforcoAtendido: setoresMetricas.reduce((acc, s) => acc + s.horasDeReforco, 0),
        trocas: trocasFiltradas.length,
        alteracoes: doPeriodo.filter((h) => h.acao !== 'escala.publicada').length,
      },
      colaboradores,
      cobertura: { porSetor: setoresMetricas, diasComFalta },
      distribuicao,
      substitutos,
      trocas: {
        porStatus: contarPor('status'),
        porTipo: contarPor('tipo'),
        itens: trocasFiltradas.slice(0, 100).map((t) => ({ id: t.id, tipo: t.tipo, status: t.status, dataOrigem: t.dataOrigem, solicitanteNome: nomeDe(t.solicitanteId), destinatarioNome: t.destinatarioId ? nomeDe(t.destinatarioId) : null, decididoPorNome: t.decididoPorNome })),
      },
      alteracoes: doPeriodo.slice(0, 100).map((h) => ({ acao: h.acao, data: h.data, usuarioAlvoNome: h.usuarioAlvoId ? nomeDe(h.usuarioAlvoId) : null, autorNome: h.autorNome, motivo: h.motivo, criadoEm: h.criadoEm })),
    };
  }
}
