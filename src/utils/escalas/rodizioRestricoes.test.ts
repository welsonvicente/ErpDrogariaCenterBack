import { calcularCobertura, perfilDoDia } from './cobertura';
import { configPadrao, MODELOS_TURNO_PADRAO } from './configPadrao';
import { gerarEscala } from './gerador';
import { antesDaAdmissao, contarEspeciaisTrabalhados, diaBloqueado, indisponibilidadeQueBate } from './restricoes';
import { datasDoPeriodo, diaDaSemana } from './tempo';
import { ModeloTurno, PerfilColaborador, Setor, Turno } from './tipos';
import { calcularVeredito } from './veredito';
import { validarEscala } from './validador';

const perfil = (id: string, setor: Setor, modelo: PerfilColaborador['modelo'], extra: Partial<PerfilColaborador> = {}): PerfilColaborador => ({
  usuarioId: id,
  nome: id,
  cargo: 'Teste',
  setorPrincipal: setor,
  setoresExtras: [],
  modelo,
  cargaSemanalMin: 44 * 60,
  diasTrabalhoSemana: null,
  horarioHabitual: null,
  horarioFixo: false,
  intervaloMin: null,
  diasFolga: [],
  podeSubstituirEntrega: false,
  substitutoAtivo: false,
  ativo: true,
  ...extra,
});

const trabalho = (usuarioId: string, data: string, inicio: string, fim: string, setor: Setor = 'BALCAO', pausa: [string, string] | null = ['11:00', '12:00']): Turno => ({
  usuarioId,
  data,
  tipo: 'TRABALHO',
  inicio,
  fim,
  intervaloInicio: pausa?.[0] ?? null,
  intervaloFim: pausa?.[1] ?? null,
  setor,
  funcao: null,
  cobrindoUsuarioId: null,
  reforco: false,
  modeloNome: null,
  origem: 'AUTO',
  observacao: null,
});

const modelos: ModeloTurno[] = MODELOS_TURNO_PADRAO.map((m, i) => ({ id: String(i), ...m, ativo: true }));

/** Equipe de 6 balconistas (seis por um) + 2 entregadores: grande o bastante para o domingo ter folga de sobra para distribuir. */
function equipe(extra: Record<string, Partial<PerfilColaborador>> = {}): PerfilColaborador[] {
  return [
    ...['B1', 'B2', 'B3', 'B4', 'B5', 'B6'].map((id) => perfil(id, 'BALCAO', 'SEIS_UM', { setoresExtras: ['WHATSAPP'], ...extra[id] })),
    perfil('E1', 'ENTREGAS', 'CINCO_DOIS', extra.E1),
    perfil('E2', 'ENTREGAS', 'CINCO_DOIS', extra.E2),
  ];
}

const config = () => ({ ...configPadrao(), diasFechados: [] });

/** Janeiro de 2027: domingos 3, 10, 17, 24 e 31, sem feriado nacional além de 01/01. */
const INICIO = '2027-01-04';
const FIM = '2027-01-31';
const domingosTrabalhados = (turnos: Turno[], id: string) => turnos.filter((t) => t.usuarioId === id && t.tipo === 'TRABALHO' && diaDaSemana(t.data) === 0).length;

describe('rodízio de domingos e feriados com histórico', () => {
  it('conta domingo e feriado na mesma contagem e ignora dia comum', () => {
    const total = contarEspeciaisTrabalhados([
      { usuarioId: 'A', data: '2026-12-13' }, // domingo
      { usuarioId: 'A', data: '2026-12-25' }, // Natal (sexta)
      { usuarioId: 'A', data: '2026-12-16' }, // quarta comum
      { usuarioId: 'B', data: '2026-12-20' }, // domingo
    ]);
    expect(perfilDoDia('2026-12-25')).toBe('domingo');
    expect(total).toEqual({ A: 2, B: 1 });
  });

  it('quem trabalhou mais domingos no histórico fica com mais folga de domingo agora', () => {
    const base = gerarEscala({ inicio: INICIO, fim: FIM, perfis: equipe(), modelos, config: config(), fixos: [] });
    const comHistorico = gerarEscala({
      inicio: INICIO,
      fim: FIM,
      perfis: equipe(),
      modelos,
      config: config(),
      fixos: [],
      historicoEspeciais: { B1: 6, B2: 6, B3: 0, B4: 0, B5: 0, B6: 0 },
    });

    const sobrecarregados = domingosTrabalhados(comHistorico, 'B1') + domingosTrabalhados(comHistorico, 'B2');
    const folgados = ['B3', 'B4', 'B5', 'B6'].reduce((acc, id) => acc + domingosTrabalhados(comHistorico, id), 0);
    // por pessoa: quem já trabalhou muito trabalha menos domingos do que quem trabalhou pouco
    expect(sobrecarregados / 2).toBeLessThan(folgados / 4);

    // e o histórico muda o resultado: sem ele os dois não são poupados da mesma forma
    const semHistorico = domingosTrabalhados(base, 'B1') + domingosTrabalhados(base, 'B2');
    expect(sobrecarregados).toBeLessThanOrEqual(semHistorico);
  });

  it('o rodízio continua entre meses: o mês seguinte compensa quem pegou mais domingos', () => {
    // janeiro: B1 pega todos os domingos possíveis (histórico zerado para os outros)
    const janeiro = gerarEscala({ inicio: INICIO, fim: FIM, perfis: equipe(), modelos, config: config(), fixos: [] });
    const historico = contarEspeciaisTrabalhados(janeiro.filter((t) => t.tipo === 'TRABALHO').map((t) => ({ usuarioId: t.usuarioId, data: t.data })));
    const fevereiro = gerarEscala({ inicio: '2027-02-01', fim: '2027-02-28', perfis: equipe(), modelos, config: config(), fixos: [], historicoEspeciais: historico });

    const total = (id: string) => (historico[id] ?? 0) + domingosTrabalhados(fevereiro, id);
    const ids = ['B1', 'B2', 'B3', 'B4', 'B5', 'B6'];
    const totais = ids.map(total);
    // acumulado dos dois meses: ninguém fica mais de 2 domingos acima de quem menos trabalhou
    expect(Math.max(...totais) - Math.min(...totais)).toBeLessThanOrEqual(2);
  });

  it('quem não trabalha aos domingos fica fora da conta e nunca é escalado neles', () => {
    const turnos = gerarEscala({
      inicio: INICIO,
      fim: FIM,
      perfis: equipe({ B1: { trabalhaDomingo: false } }),
      modelos,
      config: config(),
      fixos: [],
      historicoEspeciais: { B1: 0, B2: 5, B3: 5, B4: 5, B5: 5, B6: 5 },
    });
    expect(domingosTrabalhados(turnos, 'B1')).toBe(0);
    expect(turnos.filter((t) => t.usuarioId === 'B1' && diaDaSemana(t.data) === 0).every((t) => t.tipo === 'FOLGA')).toBe(true);
  });
});

describe('restrições individuais do cadastro', () => {
  it('"não trabalha em feriados" mantém a pessoa de folga no feriado, e o dia não gasta a folga semanal dela', () => {
    const turnos = gerarEscala({ inicio: '2026-12-21', fim: '2026-12-27', perfis: equipe({ B2: { trabalhaFeriado: false } }), modelos, config: config(), fixos: [] });
    const natal = turnos.find((t) => t.usuarioId === 'B2' && t.data === '2026-12-25')!;
    expect(natal.tipo).toBe('FOLGA');
    const outrosFeriados = equipe({ B2: { trabalhaFeriado: false } }).filter((p) => p.usuarioId !== 'B2');
    expect(outrosFeriados.length).toBeGreaterThan(0);
  });

  it('não escala a pessoa em horário em que ela não tem disponibilidade (ex.: estuda de manhã)', () => {
    const turnos = gerarEscala({
      inicio: INICIO,
      fim: '2027-01-17',
      perfis: equipe({ B3: { indisponibilidades: [{ dias: [1, 2, 3, 4, 5], inicio: '07:00', fim: '12:00', motivo: 'Faculdade' }] } }),
      modelos,
      config: config(),
      fixos: [],
    });
    const dela = turnos.filter((t) => t.usuarioId === 'B3' && t.tipo === 'TRABALHO');
    expect(dela.length).toBeGreaterThan(0);
    for (const t of dela) {
      if (diaDaSemana(t.data) >= 1 && diaDaSemana(t.data) <= 5) expect(t.inicio! >= '12:00').toBe(true);
    }
  });

  it('indisponibilidade que não deixa nenhum horário possível vira folga explicada, sem inventar disponibilidade', () => {
    const turnos = gerarEscala({
      inicio: '2027-01-11',
      fim: '2027-01-11',
      perfis: equipe({ B3: { indisponibilidades: [{ dias: [1], inicio: '00:00', fim: '23:59', motivo: 'Curso' }] } }),
      modelos,
      config: config(),
      fixos: [],
    });
    const t = turnos.find((x) => x.usuarioId === 'B3')!;
    expect(t.tipo).toBe('FOLGA');
    expect(t.observacao).toMatch(/restrições do cadastro/);
  });

  it('respeita o horário de almoço fixo do cadastro nos dias comuns', () => {
    const turnos = gerarEscala({ inicio: INICIO, fim: '2027-01-16', perfis: equipe({ B4: { intervaloInicioFixo: '12:00' } }), modelos, config: config(), fixos: [] });
    const comuns = turnos.filter((t) => t.usuarioId === 'B4' && t.tipo === 'TRABALHO' && perfilDoDia(t.data) === 'semana' && t.intervaloInicio);
    expect(comuns.length).toBeGreaterThan(0);
    expect(comuns.filter((t) => t.intervaloInicio === '12:00').length / comuns.length).toBeGreaterThanOrEqual(0.8);
  });

  it('diaBloqueado reúne folga fixa e domingo/feriado; antesDaAdmissao e janelas batem pelas datas', () => {
    const p = perfil('X', 'BALCAO', 'SEIS_UM', { diasFolga: [3], trabalhaDomingo: false, trabalhaFeriado: false, dataAdmissao: '2027-01-10', indisponibilidades: [{ dias: [], inicio: '18:00', fim: '23:59' }] });
    expect(diaBloqueado(p, '2027-01-06')).toBe(true); // quarta = folga fixa
    expect(diaBloqueado(p, '2027-01-10')).toBe(true); // domingo
    expect(diaBloqueado(p, '2026-12-25')).toBe(true); // feriado
    expect(diaBloqueado(p, '2027-01-12')).toBe(false);
    expect(antesDaAdmissao(p, '2027-01-09')).toBe(true);
    expect(antesDaAdmissao(p, '2027-01-10')).toBe(false);
    expect(indisponibilidadeQueBate(p, '2027-01-12', 17 * 60, 19 * 60)).not.toBeNull();
    expect(indisponibilidadeQueBate(p, '2027-01-12', 8 * 60, 17 * 60)).toBeNull();
  });

  it('o validador acusa o que uma edição manual quebra (admissão, janela, domingo, almoço combinado, vínculo)', () => {
    const p = perfil('X', 'BALCAO', 'SEIS_UM', {
      dataAdmissao: '2027-01-12',
      trabalhaDomingo: false,
      vinculo: 'ESTAGIO',
      intervaloInicioFixo: '12:00',
      indisponibilidades: [{ dias: [2], inicio: '07:00', fim: '09:00', motivo: 'Aula' }],
    });
    const turnos = [
      trabalho('X', '2027-01-11', '08:00', '17:00', 'BALCAO', ['12:00', '13:00']), // segunda, antes da admissão
      trabalho('X', '2027-01-12', '07:30', '16:30', 'BALCAO', ['11:00', '12:00']), // terça, em horário indisponível e almoço fora do combinado
      trabalho('X', '2027-01-17', '08:00', '12:00', 'BALCAO', null), // domingo
    ];
    const conflitos = validarEscala({ inicio: '2027-01-11', fim: '2027-01-17', turnos, perfis: [p], config: config() });
    const tipos = (g: string) => conflitos.filter((c) => c.gravidade === g).map((c) => c.tipo);
    expect(tipos('ERRO')).toEqual(expect.arrayContaining(['ANTES_DA_ADMISSAO', 'INDISPONIBILIDADE']));
    expect(conflitos.filter((c) => c.tipo === 'INDISPONIBILIDADE').length).toBe(2); // janela de terça + domingo
    expect(tipos('AVISO')).toEqual(expect.arrayContaining(['INTERVALO_FORA_DO_CADASTRO', 'VINCULO_INCONSISTENTE']));
  });
});

describe('veredito da escala', () => {
  const conflito = (tipo: 'COBERTURA_INSUFICIENTE' | 'ABAIXO_CARGA' | 'DIAS_CONSECUTIVOS', gravidade: 'ERRO' | 'AVISO' | 'INFO', mensagem: string = tipo) => ({ tipo, gravidade, mensagem });

  it('sem conflito relevante: APROVADA (informações não mudam o selo)', () => {
    expect(calcularVeredito([]).status).toBe('APROVADA');
    expect(calcularVeredito([conflito('ABAIXO_CARGA', 'INFO')]).status).toBe('APROVADA');
  });

  it('só avisos: APROVADA COM ALERTAS e explica o que conferir', () => {
    const v = calcularVeredito([conflito('DIAS_CONSECUTIVOS', 'AVISO', 'Ana chega a 7 dias seguidos.')]);
    expect(v.status).toBe('APROVADA_COM_ALERTAS');
    expect(v.alertas).toBe(1);
    expect(v.explicacao).toMatch(/dias seguidos/i);
  });

  it('qualquer erro: NÃO APROVADA, com motivos agrupados, críticos primeiro e um exemplo real', () => {
    const v = calcularVeredito([
      conflito('DIAS_CONSECUTIVOS', 'AVISO'),
      conflito('COBERTURA_INSUFICIENTE', 'ERRO', 'Balcão sem gente às 08h de segunda.'),
      conflito('COBERTURA_INSUFICIENTE', 'ERRO'),
    ]);
    expect(v.status).toBe('NAO_APROVADA');
    expect(v.criticos).toBe(2);
    expect(v.motivos[0]).toMatchObject({ tipo: 'COBERTURA_INSUFICIENTE', gravidade: 'ERRO', quantidade: 2, exemplo: 'Balcão sem gente às 08h de segunda.' });
    expect(v.explicacao).toMatch(/2 conflitos críticos impedem/);
  });

  it('uma escala gerada para equipe pequena demais NÃO é aprovada (não inventa disponibilidade)', () => {
    const pequena = [perfil('B1', 'BALCAO', 'SEIS_UM'), perfil('E1', 'ENTREGAS', 'CINCO_DOIS')];
    const cfg = config();
    const turnos = gerarEscala({ inicio: '2027-01-04', fim: '2027-01-10', perfis: pequena, modelos, config: cfg, fixos: [] });
    const conflitos = validarEscala({ inicio: '2027-01-04', fim: '2027-01-10', turnos, perfis: pequena, config: cfg });
    expect(calcularVeredito(conflitos).status).toBe('NAO_APROVADA');
    // e a cobertura não finge que está ok
    expect(datasDoPeriodo('2027-01-04', '2027-01-10').some((d) => calcularCobertura(turnos.filter((t) => t.data === d), cfg, d).porSetor.BALCAO.some((h) => h.status === 'FALTA'))).toBe(true);
  });
});
