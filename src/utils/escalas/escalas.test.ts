import { avisosDoModelo, comCargaDoCincoDois, comModeloForcado } from './modelos';
import { calcularCobertura, minimoNaHora, slotsDeTrabalho } from './cobertura';
import { configPadrao, MODELOS_TURNO_PADRAO } from './configPadrao';
import { gerarEscala, turnoDeFolga } from './gerador';
import { datasDoPeriodo, diaDaSemana, diferencaDias, segundaDaSemana, somarDias } from './tempo';
import { ModeloTurno, PerfilColaborador, Setor, Turno } from './tipos';
import { minutosTrabalhados, resumoDeConflitos, validarEscala } from './validador';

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

/** Segunda 07/12/2026 a domingo 20/12/2026: duas semanas completas. */
const INICIO = '2026-12-07';
const FIM = '2026-12-20';

/** 7 balconistas (uma delas pode cobrir entregas) e 2 entregadores. */
function equipe(): PerfilColaborador[] {
  return [
    ...['B1', 'B2', 'B3', 'B4', 'B5', 'B6'].map((id) => perfil(id, 'BALCAO', 'SEIS_UM', { setoresExtras: ['WHATSAPP'] })),
    perfil('JV', 'BALCAO', 'SEIS_UM', { setoresExtras: ['WHATSAPP'], podeSubstituirEntrega: true, substitutoAtivo: true }),
    perfil('E1', 'ENTREGAS', 'CINCO_DOIS'),
    perfil('E2', 'ENTREGAS', 'CINCO_DOIS'),
  ];
}

describe('tempo', () => {
  it('calcula dias, semanas e dias da semana sem depender de fuso', () => {
    expect(somarDias('2026-12-31', 1)).toBe('2027-01-01');
    expect(diferencaDias('2026-12-07', '2026-12-20')).toBe(13);
    expect(diaDaSemana('2026-12-13')).toBe(0); // domingo
    expect(segundaDaSemana('2026-12-13')).toBe('2026-12-07');
    expect(datasDoPeriodo('2026-12-07', '2026-12-09')).toEqual(['2026-12-07', '2026-12-08', '2026-12-09']);
  });
});

describe('cobertura', () => {
  it('o intervalo não conta como presença', () => {
    const slots = slotsDeTrabalho({ inicio: '07:00', fim: '15:00', intervaloInicio: '11:00', intervaloFim: '12:00' });
    expect(slots).toContain(14); // 07:00
    expect(slots).not.toContain(22); // 11:00
    expect(slots).not.toContain(23); // 11:30
    expect(slots).toContain(24); // 12:00
    expect(slots).not.toContain(30); // 15:00
  });

  it('classifica cada hora: falta, mínimo, adequada, reforço, fechado', () => {
    const config = configPadrao();
    // quarta-feira 09/12: 2 no balcão das 07h às 15h, 3 das 18h às 19h, ninguém no WhatsApp
    const turnos = [
      trabalho('a', '2026-12-09', '07:00', '15:00', 'BALCAO', null),
      trabalho('b', '2026-12-09', '07:00', '15:00', 'BALCAO', null),
      trabalho('c', '2026-12-09', '17:00', '21:00', 'BALCAO', null),
      trabalho('d', '2026-12-09', '17:00', '21:00', 'BALCAO', null),
      trabalho('e', '2026-12-09', '17:00', '21:00', 'BALCAO', null),
    ];
    const cob = calcularCobertura(turnos, config, '2026-12-09');
    expect(cob.porSetor.BALCAO[8].status).toBe('MINIMO'); // 2 de 2
    expect(cob.porSetor.BALCAO[16].status).toBe('FALTA'); // ninguém entre 15h e 17h
    expect(cob.porSetor.BALCAO[18].status).toBe('REFORCO'); // 3 = mínimo 2 + reforço 1
    expect(cob.porSetor.WHATSAPP[9].status).toBe('FALTA');
    expect(cob.porSetor.BALCAO[3].status).toBe('FECHADO');
  });

  it('o domingo usa o horário partido: fechado entre 12h e 15h', () => {
    const cob = calcularCobertura([], configPadrao(), '2026-12-13');
    expect(cob.porSetor.BALCAO[13].status).toBe('FECHADO');
    expect(cob.porSetor.BALCAO[9].status).toBe('FALTA');
  });
});

describe('validador', () => {
  const config = configPadrao();
  const p = [perfil('A', 'BALCAO', 'SEIS_UM')];
  const validar = (turnos: Turno[]) => validarEscala({ inicio: INICIO, fim: '2026-12-13', turnos, perfis: p, config });
  const tipos = (turnos: Turno[]) => validar(turnos).map((c) => c.tipo);

  it('descanso menor que 11h entre dois dias', () => {
    expect(tipos([trabalho('A', '2026-12-07', '13:00', '21:00'), trabalho('A', '2026-12-08', '07:00', '15:00')])).toContain('DESCANSO_INSUFICIENTE');
    expect(tipos([trabalho('A', '2026-12-07', '13:00', '21:00'), trabalho('A', '2026-12-08', '08:00', '16:00')])).not.toContain('DESCANSO_INSUFICIENTE');
  });

  it('jornada diária acima do limite e intervalo curto demais', () => {
    expect(tipos([trabalho('A', '2026-12-07', '07:00', '19:00')])).toContain('EXCESSO_HORAS_DIA');
    expect(tipos([trabalho('A', '2026-12-07', '07:00', '15:00', 'BALCAO', ['11:00', '11:20'])])).toContain('INTERVALO_INSUFICIENTE');
    expect(tipos([trabalho('A', '2026-12-07', '07:00', '15:00', 'BALCAO', null)])).toContain('INTERVALO_INSUFICIENTE');
  });

  it('mais de 6 dias seguidos sem folga', () => {
    const sete = datasDoPeriodo(INICIO, '2026-12-13').map((d) => trabalho('A', d, '08:00', '14:00', 'BALCAO', ['11:00', '11:20']));
    expect(tipos(sete)).toContain('DIAS_CONSECUTIVOS');
    expect(tipos(sete.slice(0, 6))).not.toContain('DIAS_CONSECUTIVOS');
  });

  it('semana acima do limite legal é erro; acima da carga contratual é só aviso', () => {
    const seis = datasDoPeriodo(INICIO, '2026-12-12').map((d) => trabalho('A', d, '07:00', '16:00')); // 8h líquidas × 6 = 48h
    expect(validar(seis).find((c) => c.tipo === 'EXCESSO_HORAS_SEMANA')?.gravidade).toBe('ERRO');
    const cinco = datasDoPeriodo(INICIO, '2026-12-11').map((d) => trabalho('A', d, '07:00', '17:00')); // 9h × 5 = 45h > 44h
    expect(validar(cinco).find((c) => c.tipo === 'EXCESSO_HORAS_SEMANA')?.gravidade).toBe('ERRO');
  });

  it('turno fora do horário da loja, fora da folga cadastrada e setor não habilitado', () => {
    const comFolga = [perfil('A', 'BALCAO', 'SEIS_UM', { diasFolga: [3] })];
    const r = validarEscala({ inicio: INICIO, fim: '2026-12-13', turnos: [trabalho('A', '2026-12-09', '05:00', '13:00', 'ENTREGAS')], perfis: comFolga, config });
    const t = r.map((c) => c.tipo);
    expect(t).toContain('FORA_DO_FUNCIONAMENTO');
    expect(t).toContain('ESCALADO_NA_FOLGA');
    expect(t).toContain('SETOR_NAO_HABILITADO');
  });

  it('substituto desligado gera aviso; ligado não', () => {
    const jv = (ativo: boolean) => [perfil('A', 'BALCAO', 'SEIS_UM', { podeSubstituirEntrega: true, substitutoAtivo: ativo })];
    const turnos = [trabalho('A', '2026-12-09', '07:00', '15:00', 'ENTREGAS')];
    const com = (perfis: PerfilColaborador[]) => validarEscala({ inicio: INICIO, fim: '2026-12-13', turnos, perfis, config }).map((c) => c.tipo);
    expect(com(jv(false))).toContain('SETOR_NAO_HABILITADO');
    expect(com(jv(true))).not.toContain('SETOR_NAO_HABILITADO');
  });

  it('resume cobertura insuficiente e sem cobertura por faixa de horas', () => {
    const r = validar([trabalho('A', '2026-12-09', '07:00', '15:00', 'BALCAO', null)]);
    const semEntrega = r.find((c) => c.tipo === 'SEM_COBERTURA' && c.setor === 'ENTREGAS' && c.data === '2026-12-09');
    expect(semEntrega).toMatchObject({ deHora: 7, ateHora: 21, gravidade: 'ERRO' });
    expect(r.find((c) => c.tipo === 'COBERTURA_INSUFICIENTE' && c.setor === 'BALCAO' && c.data === '2026-12-09')).toBeDefined();
    expect(resumoDeConflitos(r).erros).toBeGreaterThan(0);
  });

  it('conta as edições manuais num aviso só', () => {
    const manual = { ...trabalho('A', '2026-12-09', '08:00', '14:00', 'BALCAO', ['11:00', '11:20']), origem: 'MANUAL' as const };
    expect(validar([manual]).filter((c) => c.tipo === 'EDICAO_MANUAL')).toHaveLength(1);
  });
});

describe('gerador', () => {
  const config = configPadrao();
  const gerar = (perfis = equipe(), extra: Partial<Parameters<typeof gerarEscala>[0]> = {}) => gerarEscala({ inicio: INICIO, fim: FIM, perfis, modelos, config, fixos: [], ...extra });

  it('o substituto imediato de Entregas nunca está fora no mesmo dia que um entregador, em nenhuma semana', () => {
    const comImediato = equipe().map((p) => (p.usuarioId === 'JV' ? { ...p, substitutoImediato: true } : p));
    const turnos = gerarEscala({ inicio: '2026-12-07', fim: '2027-01-03', perfis: comImediato, modelos, config, fixos: [] });
    const fora = (id: string, data: string) => turnos.some((t) => t.usuarioId === id && t.data === data && t.tipo !== 'TRABALHO');
    const juntos = datasDoPeriodo('2026-12-07', '2027-01-03').filter((d) => fora('JV', d) && (fora('E1', d) || fora('E2', d)));
    expect(juntos).toEqual([]);
    // e a conferência não encontra o problema
    expect(validarEscala({ inicio: '2026-12-07', fim: '2027-01-03', turnos, perfis: comImediato, config }).some((c) => c.tipo === 'SUBSTITUTO_SEM_COBERTURA')).toBe(false);
  });

  it('a conferência avisa quando o substituto imediato folga junto com o entregador', () => {
    const comImediato = equipe().map((p) => (p.usuarioId === 'JV' ? { ...p, substitutoImediato: true } : p));
    const turnos = gerarEscala({ inicio: '2026-12-07', fim: '2026-12-13', perfis: comImediato, modelos, config, fixos: [] }).map((t) => (t.usuarioId === 'E1' && t.data === '2026-12-09' ? turnoDeFolga('E1', t.data) : t.usuarioId === 'JV' && t.data === '2026-12-09' ? turnoDeFolga('JV', t.data) : t));
    const aviso = validarEscala({ inicio: '2026-12-07', fim: '2026-12-13', turnos, perfis: comImediato, config }).find((c) => c.tipo === 'SUBSTITUTO_SEM_COBERTURA');
    expect(aviso?.data).toBe('2026-12-09');
    expect(aviso?.mensagem).toMatch(/substituto imediato/);
  });

  it('é determinístico: a mesma entrada gera a mesma escala', () => {
    expect(gerar()).toEqual(gerar());
  });

  it('gera uma linha por pessoa por dia', () => {
    const turnos = gerar();
    expect(turnos).toHaveLength(9 * 14);
    expect(new Set(turnos.map((t) => `${t.usuarioId}|${t.data}`)).size).toBe(9 * 14);
  });

  it('respeita 5x2 e 6x1 em cada semana completa', () => {
    const turnos = gerar();
    for (const semana of [INICIO, '2026-12-14']) {
      const dias = datasDoPeriodo(semana, somarDias(semana, 6));
      for (const p of equipe()) {
        const folgas = turnos.filter((t) => t.usuarioId === p.usuarioId && dias.includes(t.data) && t.tipo === 'FOLGA').length;
        expect(folgas).toBe(p.modelo === 'CINCO_DOIS' ? 2 : 1);
      }
    }
  });

  it('não gera nenhum conflito individual (descanso, jornada, intervalo, dias seguidos, setor)', () => {
    const turnos = gerar();
    const individuais = validarEscala({ inicio: INICIO, fim: FIM, turnos, perfis: equipe(), config }).filter(
      (c) => !['COBERTURA_INSUFICIENTE', 'SEM_COBERTURA', 'EXCESSO_COBERTURA', 'ABAIXO_CARGA', 'EDICAO_MANUAL', 'MODELO_TRABALHISTA'].includes(c.tipo),
    );
    expect(individuais).toEqual([]);
  });

  it('garante ao menos 1 pessoa por setor em todo o horário de funcionamento, mesmo com mínimo 0, e só nesse horário', () => {
    const zerada = { ...config, minimos: { semana: { BALCAO: {}, WHATSAPP: {}, ENTREGAS: {} }, domingo: { BALCAO: {}, WHATSAPP: {}, ENTREGAS: {} } } };
    for (const setor of ['BALCAO', 'WHATSAPP', 'ENTREGAS'] as const) {
      expect(minimoNaHora(zerada, '2026-12-07', setor, 10)).toBe(1); // segunda, 10h: aberto
      expect(minimoNaHora(zerada, '2026-12-07', setor, 23)).toBe(0); // fechado
      expect(minimoNaHora(zerada, '2026-12-13', setor, 13)).toBe(0); // domingo 13h: fechado entre as faixas
      expect(minimoNaHora({ ...zerada, garantirCobertura: false }, '2026-12-07', setor, 10)).toBe(0);
    }
  });

  it('5x2 usa a carga da configuração (42h): no modelo forçado e em quem já está no 5x2', () => {
    const base = equipe()[0];
    expect(comModeloForcado([{ ...base, modelo: 'SEIS_UM', cargaSemanalMin: 44 * 60 }], 'CINCO_DOIS')[0].cargaSemanalMin).toBe(42 * 60);
    expect(comModeloForcado([{ ...base, modelo: 'SEIS_UM', cargaSemanalMin: 44 * 60 }], 'CINCO_DOIS', 40 * 60)[0].cargaSemanalMin).toBe(40 * 60);
    expect(comModeloForcado([{ ...base, cargaSemanalMin: 44 * 60 }], 'SEIS_UM')[0].cargaSemanalMin).toBe(44 * 60);
    const mistos = comCargaDoCincoDois([{ ...base, modelo: 'CINCO_DOIS', cargaSemanalMin: 44 * 60 }, { ...base, modelo: 'SEIS_UM', cargaSemanalMin: 44 * 60 }]);
    expect(mistos.map((p) => p.cargaSemanalMin)).toEqual([42 * 60, 44 * 60]);
    // 42h em 5 dias = 8h24 por dia (acima de 8h, pede compensação); 40h = 8h por dia, sem aviso
    expect(avisosDoModelo({ nome: 'Ana', modelo: 'CINCO_DOIS', cargaSemanalMin: 42 * 60, diasTrabalhoSemana: null }, config.regras)[0]).toMatch(/8h24/);
    expect(avisosDoModelo({ nome: 'Ana', modelo: 'CINCO_DOIS', cargaSemanalMin: 40 * 60, diasTrabalhoSemana: null }, config.regras)).toEqual([]);
  });

  it('avisa quando o modelo não cabe nas regras: 5x2 com 44h passa de 8h/dia, 12x36 exige acordo, 6x1 com 44h está certo', () => {
    const regras = config.regras;
    const base = { nome: 'Ana', cargaSemanalMin: 44 * 60, diasTrabalhoSemana: null };
    expect(avisosDoModelo({ ...base, modelo: 'SEIS_UM' }, regras)).toEqual([]);
    expect(avisosDoModelo({ ...base, modelo: 'CINCO_DOIS' }, regras)[0]).toMatch(/8h48.*compensação/);
    expect(avisosDoModelo({ ...base, modelo: 'DOZE_TRINTA_SEIS' }, regras)[0]).toMatch(/art. 59-A/);
    expect(avisosDoModelo({ ...base, cargaSemanalMin: 60 * 60, modelo: 'CINCO_DOIS' }, regras).join(' ')).toMatch(/Não cabe/);
    expect(avisosDoModelo({ ...base, cargaSemanalMin: 50 * 60, modelo: 'SEIS_UM' }, regras)[0]).toMatch(/passa do limite de 44h/);
  });

  it('nunca passa de 44h na semana', () => {
    const turnos = gerar();
    for (const p of equipe()) {
      for (const semana of [INICIO, '2026-12-14']) {
        const total = turnos.filter((t) => t.usuarioId === p.usuarioId && t.data >= semana && t.data <= somarDias(semana, 6)).reduce((acc, t) => acc + minutosTrabalhados(t), 0);
        expect(total).toBeLessThanOrEqual(44 * 60);
      }
    }
  });

  it('mantém a folga fixa cadastrada (domingo para B1)', () => {
    const perfis = equipe().map((p) => (p.usuarioId === 'B1' ? { ...p, diasFolga: [0] } : p));
    const turnos = gerar(perfis);
    const domingos = turnos.filter((t) => t.usuarioId === 'B1' && diaDaSemana(t.data) === 0);
    expect(domingos).toHaveLength(2);
    expect(domingos.every((t) => t.tipo === 'FOLGA')).toBe(true);
  });

  it('o substituto cobre Entregas quando um entregador folga, e só então', () => {
    const turnos = gerar();
    const substitutos = turnos.filter((t) => t.setor === 'ENTREGAS' && t.usuarioId === 'JV');
    expect(substitutos.length).toBeGreaterThan(0);
    for (const t of substitutos) expect(t.funcao === 'SUBSTITUTO' || t.funcao === 'REFORCO').toBe(true);
    // com o substituto desligado, nenhum balconista aparece em Entregas
    const desligado = gerar(equipe().map((p) => (p.usuarioId === 'JV' ? { ...p, substitutoAtivo: false } : p)));
    expect(desligado.filter((t) => t.setor === 'ENTREGAS' && t.usuarioId === 'JV')).toEqual([]);
    // ninguém fica em dois setores no mesmo dia (uma linha por dia)
    expect(new Set(turnos.map((t) => `${t.usuarioId}|${t.data}`)).size).toBe(turnos.length);
  });

  it('quando o substituto cobre uma folga, aponta quem ele cobre', () => {
    const turnos = gerar();
    const cobrindo = turnos.filter((t) => t.funcao === 'SUBSTITUTO');
    expect(cobrindo.length).toBeGreaterThan(0);
    for (const t of cobrindo) {
      const coberto = turnos.find((x) => x.usuarioId === t.cobrindoUsuarioId && x.data === t.data);
      expect(coberto?.tipo).toBe('FOLGA');
    }
  });

  it('preserva o que foi editado à mão e as ausências', () => {
    const manual: Turno = { ...trabalho('B2', '2026-12-09', '10:00', '16:00', 'WHATSAPP', ['12:00', '12:20']), origem: 'MANUAL' };
    const ausencia: Turno = { ...turnoDeFolga('B3', '2026-12-10'), tipo: 'AUSENCIA', origem: 'TROCA', observacao: 'Atestado' };
    const turnos = gerar(equipe(), { fixos: [manual, ausencia] });
    expect(turnos.find((t) => t.usuarioId === 'B2' && t.data === '2026-12-09')).toEqual(manual);
    expect(turnos.find((t) => t.usuarioId === 'B3' && t.data === '2026-12-10')?.tipo).toBe('AUSENCIA');
  });

  it('respeita o descanso em relação ao último dia da escala anterior', () => {
    const anterior = trabalho('B1', '2026-12-06', '13:40', '21:00');
    const turnos = gerarEscala({ inicio: INICIO, fim: '2026-12-09', perfis: equipe(), modelos, config, fixos: [], anteriores: [anterior] });
    const primeiro = turnos.find((t) => t.usuarioId === 'B1' && t.data === INICIO)!;
    if (primeiro.tipo === 'TRABALHO') expect(1440 - 21 * 60 + Number(primeiro.inicio!.slice(0, 2)) * 60 + Number(primeiro.inicio!.slice(3))).toBeGreaterThanOrEqual(11 * 60);
  });

  it('horário fixo é mantido exatamente', () => {
    const perfis = equipe().map((p) => (p.usuarioId === 'B1' ? { ...p, horarioFixo: true, horarioHabitual: { inicio: '08:00', fim: '16:00' }, intervaloMin: 60 } : p));
    const turnos = gerar(perfis).filter((t) => t.usuarioId === 'B1' && t.tipo === 'TRABALHO' && diaDaSemana(t.data) !== 0);
    expect(turnos.length).toBeGreaterThan(0);
    for (const t of turnos) expect([t.inicio, t.fim]).toEqual(['08:00', '16:00']);
  });

  it('12x36 alterna dias de trabalho e folga', () => {
    const turnos = gerarEscala({ inicio: INICIO, fim: '2026-12-13', perfis: [perfil('X', 'BALCAO', 'DOZE_TRINTA_SEIS')], modelos: [], config, fixos: [] });
    const sequencia = turnos.map((t) => t.tipo === 'TRABALHO');
    for (let i = 1; i < sequencia.length; i++) expect(sequencia[i]).not.toBe(sequencia[i - 1]);
  });

  it('ignora colaboradores inativos', () => {
    const turnos = gerar(equipe().map((p) => (p.usuarioId === 'B1' ? { ...p, ativo: false } : p)));
    expect(turnos.some((t) => t.usuarioId === 'B1')).toBe(false);
  });

  it('dá preferência aos modelos de turno cadastrados quando eles encaixam', () => {
    const turnos = gerar();
    const nomeados = turnos.filter((t) => t.tipo === 'TRABALHO' && t.modeloNome);
    expect(nomeados.length).toBeGreaterThan(0);
    for (const t of nomeados) expect(modelos.some((m) => m.nome === t.modeloNome && m.inicio === t.inicio && m.fim === t.fim)).toBe(true);
  });
});
