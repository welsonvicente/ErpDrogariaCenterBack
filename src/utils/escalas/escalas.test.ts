import { avisosDoModelo, comCargaDoCincoDois, comModeloForcado } from './modelos';
import { calcularCobertura, minimoNaHora, perfilDoDia, slotsDeTrabalho } from './cobertura';
import { configPadrao, MODELOS_TURNO_PADRAO, minimosUniformes } from './configPadrao';
import { feriadoDe } from './feriados';
import { domingoFixo, gerarEscala, turnoDeFolga } from './gerador';
import { datasDoPeriodo, diaDaSemana, diferencaDias, paraMinutos, segundaDaSemana, somarDias } from './tempo';
import { ConfigEscala, ModeloTurno, PerfilColaborador, Setor, Turno } from './tipos';
import { minutosDeIntervalo, minutosTrabalhados, resumoDeConflitos, validarEscala } from './validador';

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

  it('5x2: o domingo fica só com quem o dia exige (o mínimo) e as folgas vão para os dias de semana mais cheios', () => {
    // 8 pessoas (6 de balcão que cobrem WhatsApp e 2 entregadores), todas 5x2 de 42h; mínimo 1 por setor = 3 no domingo
    const time = [...['B1', 'B2', 'B3', 'B4', 'B5', 'B6'].map((id) => perfil(id, 'BALCAO', 'CINCO_DOIS', { setoresExtras: ['WHATSAPP'], cargaSemanalMin: 42 * 60 })), perfil('E1', 'ENTREGAS', 'CINCO_DOIS', { cargaSemanalMin: 42 * 60 }), perfil('E2', 'ENTREGAS', 'CINCO_DOIS', { cargaSemanalMin: 42 * 60 })];
    const umPorSetor = configPadrao();
    umPorSetor.minimos = { semana: minimosUniformes(umPorSetor.funcionamento.semana, { BALCAO: 1, WHATSAPP: 1, ENTREGAS: 1 }), domingo: minimosUniformes(umPorSetor.funcionamento.domingo, { BALCAO: 1, WHATSAPP: 1, ENTREGAS: 1 }) };
    const datas = datasDoPeriodo('2027-01-04', '2027-01-31');
    const turnos = gerarEscala({ inicio: '2027-01-04', fim: '2027-01-31', perfis: time, modelos, config: umPorSetor, fixos: [] });
    const trabalham = (d: string) => turnos.filter((t) => t.data === d && t.tipo === 'TRABALHO').length;
    // antes desse ajuste quase toda a equipe (7 de 8) caía no domingo; o mínimo são 3
    for (const d of datas.filter((x) => diaDaSemana(x) === 0 && !feriadoDe(x))) expect(trabalham(d)).toBeLessThanOrEqual(4);
    for (const d of datas.filter((x) => diaDaSemana(x) >= 1 && diaDaSemana(x) <= 4 && !feriadoDe(x))) expect(trabalham(d)).toBeGreaterThanOrEqual(5);
  });

  it('não deixa ninguém com 3 ou mais dias de folga seguidos (nem emendando uma semana na outra)', () => {
    const turnos = gerarEscala({ inicio: '2026-12-07', fim: '2027-01-03', perfis: equipe(), modelos, config, fixos: [] });
    const datas = datasDoPeriodo('2026-12-07', '2027-01-03');
    for (const p of equipe()) {
      let seguidos = 0;
      for (const d of datas) {
        seguidos = turnos.some((t) => t.usuarioId === p.usuarioId && t.data === d && t.tipo === 'TRABALHO') ? 0 : seguidos + 1;
        expect(seguidos).toBeLessThan(3);
      }
    }
  });

  it('quem tem horário livre no domingo/feriado não fica preso ao horário fixo desses dias; os demais seguem nele', () => {
    const inicio = '2026-12-07';
    const fim = '2027-01-03';
    const diasEspeciais = datasDoPeriodo(inicio, fim).filter((d) => diaDaSemana(d) === 0 || feriadoDe(d));
    const fixo = domingoFixo(config)!;
    const noFixo = (t: Turno) => !!t.inicio && !!t.fim && paraMinutos(t.inicio) === fixo.inicio && paraMinutos(t.fim) === fixo.fim;
    const especiais = (perfis: PerfilColaborador[]) => gerarEscala({ inicio, fim, perfis, modelos, config, fixos: [] }).filter((t) => diasEspeciais.includes(t.data) && t.tipo === 'TRABALHO');

    // sem a opção, todo mundo faz o horário fixo
    expect(especiais(equipe()).every(noFixo)).toBe(true);

    // com a opção só em quem a tem: os outros continuam no horário fixo e quem a tem varia o horário
    const livres = new Set(['E1', 'E2', 'B1', 'B2']);
    const turnos = especiais(equipe().map((p) => (livres.has(p.usuarioId) ? { ...p, horarioLivreDomingo: true } : p)));
    expect(turnos.filter((t) => !livres.has(t.usuarioId)).every(noFixo)).toBe(true);
    const dosLivres = turnos.filter((t) => livres.has(t.usuarioId));
    expect(dosLivres.length).toBeGreaterThan(0);
    expect(dosLivres.some((t) => !noFixo(t))).toBe(true);
    for (const t of dosLivres) expect(minutosTrabalhados(t)).toBeLessThanOrEqual(config.regras.jornadaMaximaDiariaMin);
  });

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
      (c) => !['COBERTURA_INSUFICIENTE', 'SEM_COBERTURA', 'EXCESSO_COBERTURA', 'ABAIXO_CARGA', 'EDICAO_MANUAL', 'MODELO_TRABALHISTA', 'ALMOCO_SIMULTANEO'].includes(c.tipo),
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

describe('domingo fixo (08–12 e 15–20) e compensação na semana', () => {
  const config = configPadrao();
  const gerar = (perfis = equipe()) => gerarEscala({ inicio: INICIO, fim: FIM, perfis, modelos, config, fixos: [] });
  const domingos = ['2026-12-13', '2026-12-20'];

  it('todo mundo que trabalha no domingo faz 08:00–20:00 com almoço de 12:00 às 15:00, qualquer que seja o horário da semana', () => {
    // um deles com horário fixo de semana bem diferente
    const perfis = equipe().map((p) => (p.usuarioId === 'B2' ? { ...p, horarioFixo: true, horarioHabitual: { inicio: '09:00', fim: '18:00' }, intervaloMin: 60 } : p));
    const turnos = gerar(perfis).filter((t) => domingos.includes(t.data) && t.tipo === 'TRABALHO');
    expect(turnos.length).toBeGreaterThan(0);
    for (const t of turnos) {
      expect([t.inicio, t.intervaloInicio, t.intervaloFim, t.fim]).toEqual(['08:00', '12:00', '15:00', '20:00']);
    }
  });

  it('o domingo trabalhado tem 9h líquidas e nunca fica fora do horário da loja', () => {
    const turnos = gerar().filter((t) => domingos.includes(t.data) && t.tipo === 'TRABALHO');
    for (const t of turnos) expect(minutosTrabalhados(t)).toBe(9 * 60);
    const conflitos = validarEscala({ inicio: INICIO, fim: FIM, turnos: gerar(), perfis: equipe(), config });
    expect(conflitos.filter((c) => c.tipo === 'FORA_DO_FUNCIONAMENTO')).toEqual([]);
  });

  it('quem trabalha no domingo compensa a diferença nos outros dias: a semana fecha na carga contratual', () => {
    const turnos = gerar();
    for (const p of equipe()) {
      for (const semana of [INICIO, '2026-12-14']) {
        const doDomingo = turnos.some((t) => t.usuarioId === p.usuarioId && t.data === somarDias(semana, 6) && t.tipo === 'TRABALHO');
        if (!doDomingo) continue;
        const total = turnos.filter((t) => t.usuarioId === p.usuarioId && t.data >= semana && t.data <= somarDias(semana, 6)).reduce((acc, t) => acc + minutosTrabalhados(t), 0);
        // a diferença do domingo sai dos outros dias: a semana nunca passa da carga (44h no teste) e fica perto dela
        expect(total).toBeLessThanOrEqual(p.cargaSemanalMin + 30);
        expect(total).toBeGreaterThanOrEqual(p.cargaSemanalMin - 3 * 60);
      }
    }
  });

  it('os dias de semana de quem trabalha no domingo ficam mais curtos que os de quem folga no domingo', () => {
    const turnos = gerar();
    const media = (usuarioId: string, semana: string) => {
      const dias = turnos.filter((t) => t.usuarioId === usuarioId && t.data >= semana && t.data < somarDias(semana, 6) && t.tipo === 'TRABALHO');
      return dias.reduce((acc, t) => acc + minutosTrabalhados(t), 0) / Math.max(1, dias.length);
    };
    const trabalha = equipe().find((p) => p.modelo === 'SEIS_UM' && turnos.some((t) => t.usuarioId === p.usuarioId && t.data === '2026-12-13' && t.tipo === 'TRABALHO'))!;
    const folga = equipe().find((p) => p.modelo === 'SEIS_UM' && turnos.some((t) => t.usuarioId === p.usuarioId && t.data === '2026-12-13' && t.tipo === 'FOLGA'));
    if (folga) expect(media(trabalha.usuarioId, INICIO)).toBeLessThan(media(folga.usuarioId, INICIO));
    else expect(media(trabalha.usuarioId, INICIO)).toBeLessThan((44 * 60) / 6 + 1);
  });

  it('domingoFixo só vale com duas faixas; com uma faixa só o domingo segue a regra comum', () => {
    expect(domingoFixo(config)).toEqual({ inicio: 480, fim: 1200, pausaIni: 720, pausaFim: 900, liquido: 540 });
    expect(domingoFixo({ ...config, funcionamento: { ...config.funcionamento, domingo: [{ inicio: '08:00', fim: '20:00' }] } })).toBeNull();
  });
});

describe('mês inteiro', () => {
  const config = configPadrao();
  const MES_INI = '2026-12-01';
  const MES_FIM = '2026-12-31';
  const mes = () => gerarEscala({ inicio: MES_INI, fim: MES_FIM, perfis: equipe(), modelos, config, fixos: [] });

  it('gera os 31 dias para todo mundo, sem lacunas nem duplicidade, em poucos segundos', () => {
    const t0 = Date.now();
    const turnos = mes();
    expect(Date.now() - t0).toBeLessThan(20000);
    expect(turnos).toHaveLength(9 * 31);
    expect(new Set(turnos.map((t) => `${t.usuarioId}|${t.data}`)).size).toBe(9 * 31);
  });

  it('respeita descanso, jornada, intervalo e dias seguidos ao longo do mês, inclusive nas semanas partidas nas pontas', () => {
    const turnos = mes();
    const individuais = validarEscala({ inicio: MES_INI, fim: MES_FIM, turnos, perfis: equipe(), config }).filter(
      (c) => !['COBERTURA_INSUFICIENTE', 'SEM_COBERTURA', 'EXCESSO_COBERTURA', 'ABAIXO_CARGA', 'EDICAO_MANUAL', 'MODELO_TRABALHISTA', 'ALMOCO_SIMULTANEO'].includes(c.tipo),
    );
    expect(individuais).toEqual([]);
  });

  it('o domingo continua fixo (08–12 e 15–20) em todos os domingos do mês', () => {
    const domingos = datasDoPeriodo(MES_INI, MES_FIM).filter((d) => diaDaSemana(d) === 0);
    expect(domingos).toHaveLength(4);
    for (const t of mes().filter((x) => domingos.includes(x.data) && x.tipo === 'TRABALHO')) {
      expect([t.inicio, t.intervaloInicio, t.intervaloFim, t.fim]).toEqual(['08:00', '12:00', '15:00', '20:00']);
    }
  });

  it('cada semana completa do mês tem as folgas do modelo (5x2 = 2, 6x1 = 1)', () => {
    const turnos = mes();
    for (const semana of ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']) {
      const fimSemana = somarDias(semana, 6);
      if (fimSemana > MES_FIM) continue;
      for (const p of equipe()) {
        const folgas = turnos.filter((t) => t.usuarioId === p.usuarioId && t.data >= semana && t.data <= fimSemana && t.tipo === 'FOLGA').length;
        expect(folgas).toBe(p.modelo === 'CINCO_DOIS' ? 2 : 1);
      }
    }
  });
});

describe('dia de loja fechada', () => {
  const base = configPadrao();
  const FECHADO = '2026-12-09'; // quarta
  const config: ConfigEscala = { ...base, diasFechados: [{ data: FECHADO, motivo: 'Inventário' }] };
  const gerar = (cfg: ConfigEscala = config) => gerarEscala({ inicio: INICIO, fim: '2026-12-13', perfis: equipe(), modelos, config: cfg, fixos: [] });

  it('ninguém trabalha no dia fechado: todos aparecem de folga, com a observação "Loja fechada"', () => {
    const doDia = gerar().filter((t) => t.data === FECHADO);
    expect(doDia).toHaveLength(9);
    expect(doDia.every((t) => t.tipo === 'FOLGA' && t.observacao === 'Loja fechada neste dia.')).toBe(true);
  });

  it('nenhum setor exige gente no dia fechado, então não há conflito de cobertura nele', () => {
    const turnos = gerar();
    const conflitos = validarEscala({ inicio: INICIO, fim: '2026-12-13', turnos, perfis: equipe(), config });
    expect(conflitos.filter((c) => c.data === FECHADO && ['SEM_COBERTURA', 'COBERTURA_INSUFICIENTE', 'EXCESSO_COBERTURA'].includes(c.tipo))).toEqual([]);
    expect(minimoNaHora(config, FECHADO, 'BALCAO', 10)).toBe(0);
    expect(calcularCobertura(turnos.filter((t) => t.data === FECHADO), config, FECHADO).porSetor.BALCAO.every((h) => h.status === 'FECHADO')).toBe(true);
  });

  it('a folga semanal de cada um continua valendo e cai num dia aberto (o dia fechado não conta como folga)', () => {
    const turnos = gerar();
    for (const p of equipe()) {
      const folgasAbertas = turnos.filter((t) => t.usuarioId === p.usuarioId && t.tipo === 'FOLGA' && t.data !== FECHADO).length;
      expect(folgasAbertas).toBe(p.modelo === 'CINCO_DOIS' ? 2 : 1);
    }
  });

  it('loja fechada num dia que já era folga cadastrada da pessoa conta como uma das duas folgas (não vira uma terceira)', () => {
    const comFolgaFixa = equipe().map((p) => (p.modelo === 'CINCO_DOIS' ? { ...p, diasFolga: [3] } : p)); // quarta = o dia fechado
    const turnos = gerarEscala({ inicio: INICIO, fim: '2026-12-13', perfis: comFolgaFixa, modelos, config, fixos: [] });
    for (const p of comFolgaFixa.filter((x) => x.modelo === 'CINCO_DOIS')) {
      const folgasAbertas = turnos.filter((t) => t.usuarioId === p.usuarioId && t.tipo === 'FOLGA' && t.data !== FECHADO).length;
      expect(folgasAbertas).toBe(1);
    }
    // quem não tinha folga nesse dia continua com as 2 folgas em dias abertos
    for (const p of comFolgaFixa.filter((x) => x.modelo === 'SEIS_UM')) {
      expect(turnos.filter((t) => t.usuarioId === p.usuarioId && t.tipo === 'FOLGA' && t.data !== FECHADO).length).toBe(1);
    }
  });

  it('folga fixa vale sempre: estagiário de 6h em 5 dias, só seg–sex, nunca cai em sábado ou domingo', () => {
    const estagiario = perfil('EST', 'BALCAO', 'PERSONALIZADO', {
      cargaSemanalMin: 30 * 60,
      diasTrabalhoSemana: 5,
      diasFolga: [0, 6],
      intervaloMin: 0, // 6h seguidas, sem o almoço de 1h: 07–13 rende 6h líquidas
      horarioFixo: true,
      horarioHabitual: { inicio: '07:00', fim: '13:00' },
    });
    const perfis = [...equipe(), estagiario];
    const turnos = gerarEscala({ inicio: INICIO, fim: FIM, perfis, modelos, config: { ...config, diasFechados: [] }, fixos: [] }).filter((t) => t.usuarioId === 'EST');
    const trabalhados = turnos.filter((t) => t.tipo === 'TRABALHO');
    expect(trabalhados).toHaveLength(10);
    for (const t of trabalhados) {
      expect([0, 6]).not.toContain(diaDaSemana(t.data));
      expect([t.inicio, t.fim]).toEqual(['07:00', '13:00']);
    }
    const semana1 = trabalhados.filter((t) => t.data <= '2026-12-13').reduce((acc, t) => acc + minutosTrabalhados(t), 0);
    expect(semana1).toBe(30 * 60);
  });

  it('folga fixa vale mesmo quando passa da cota da semana (5 folgas fixas com 5 dias de trabalho): ninguém é escalado nelas', () => {
    const contraditorio = perfil('EST', 'BALCAO', 'PERSONALIZADO', { cargaSemanalMin: 30 * 60, diasTrabalhoSemana: 5, diasFolga: [1, 2, 3, 4, 5], horarioFixo: true, horarioHabitual: { inicio: '07:00', fim: '13:00' } });
    const turnos = gerarEscala({ inicio: INICIO, fim: FIM, perfis: [...equipe(), contraditorio], modelos, config, fixos: [] });
    for (const t of turnos.filter((x) => x.usuarioId === 'EST' && x.tipo === 'TRABALHO')) expect([1, 2, 3, 4, 5]).not.toContain(diaDaSemana(t.data));
    expect(turnos.filter((x) => x.usuarioId === 'EST' && x.tipo === 'FOLGA').length).toBeGreaterThanOrEqual(10);
  });

  it('sem o dia fechado, o mesmo dia volta a ter gente trabalhando', () => {
    const aberto = gerar(base).filter((t) => t.data === FECHADO && t.tipo === 'TRABALHO');
    expect(aberto.length).toBeGreaterThan(5);
  });

  it('domingo fechado: ninguém trabalha e a semana não reserva as 9h do domingo', () => {
    const cfg: ConfigEscala = { ...base, diasFechados: [{ data: '2026-12-13', motivo: null }] };
    const turnos = gerar(cfg);
    expect(turnos.filter((t) => t.data === '2026-12-13' && t.tipo === 'TRABALHO')).toEqual([]);
    for (const p of equipe().filter((x) => x.modelo === 'SEIS_UM')) {
      const total = turnos.filter((t) => t.usuarioId === p.usuarioId).reduce((acc, t) => acc + minutosTrabalhados(t), 0);
      expect(total).toBeGreaterThan(30 * 60);
      expect(total).toBeLessThanOrEqual(44 * 60);
    }
  });
});

describe('feriado nacional: a loja abre com o horário de domingo', () => {
  const config = configPadrao();
  const FERIADO = '2026-12-25'; // sexta, Natal
  const INI = '2026-12-21';
  const FIM_SEMANA = '2026-12-27';
  const gerar = (cfg: ConfigEscala = config) => gerarEscala({ inicio: INI, fim: FIM_SEMANA, perfis: equipe(), modelos, config: cfg, fixos: [] });

  it('o feriado usa o funcionamento e os mínimos de domingo (08–12 e 15–20), não o de dia útil', () => {
    expect(perfilDoDia(FERIADO)).toBe('domingo');
    expect(perfilDoDia('2026-12-24')).toBe('semana');
    expect(minimoNaHora(config, FERIADO, 'BALCAO', 7)).toBe(0); // 07h: aberto numa sexta comum, fechado no horário de domingo
    expect(minimoNaHora(config, FERIADO, 'BALCAO', 9)).toBeGreaterThanOrEqual(2);
    expect(minimoNaHora(config, FERIADO, 'BALCAO', 13)).toBe(0); // almoço da loja
  });

  it('quem trabalha no feriado faz o turno fixo de domingo: 08–12, almoço, 15–20', () => {
    const turnos = gerar().filter((t) => t.data === FERIADO && t.tipo === 'TRABALHO');
    expect(turnos.length).toBeGreaterThanOrEqual(4);
    for (const t of turnos) expect([t.inicio, t.intervaloInicio, t.intervaloFim, t.fim]).toEqual(['08:00', '12:00', '15:00', '20:00']);
  });

  it('a diferença do feriado sai dos outros dias da semana: ninguém passa da carga', () => {
    const turnos = gerar();
    for (const p of equipe()) {
      const total = turnos.filter((t) => t.usuarioId === p.usuarioId).reduce((acc, t) => acc + minutosTrabalhados(t), 0);
      expect(total).toBeLessThanOrEqual(p.cargaSemanalMin + 30);
    }
  });

  it('o feriado não gera conflito de cobertura nem de jornada', () => {
    const turnos = gerar();
    const conflitos = validarEscala({ inicio: INI, fim: FIM_SEMANA, turnos, perfis: equipe(), config }).filter((c) => c.data === FERIADO);
    expect(conflitos.filter((c) => ['FORA_DO_FUNCIONAMENTO', 'DESCANSO_INSUFICIENTE', 'EXCESSO_HORAS_DIA', 'INTERVALO_INSUFICIENTE'].includes(c.tipo))).toEqual([]);
  });

  it('se a loja não abrir nesse feriado, marcar como fechada vale mais que o horário de domingo', () => {
    const fechada: ConfigEscala = { ...config, diasFechados: [{ data: FERIADO, motivo: 'Feriado: Natal' }] };
    expect(gerar(fechada).filter((t) => t.data === FERIADO && t.tipo === 'TRABALHO')).toEqual([]);
    expect(minimoNaHora(fechada, FERIADO, 'BALCAO', 9)).toBe(0);
  });
});

describe('5x2 de 42h: 8h24 por dia, 1h de intervalo e almoço escalonado', () => {
  const config = configPadrao();
  const INI = '2026-08-03'; // segunda; agosto de 2026 não tem feriado nacional
  const FIM = '2026-08-30';
  const semanas = ['2026-08-03', '2026-08-10', '2026-08-17', '2026-08-24'];
  const equipe = (): PerfilColaborador[] =>
    comModeloForcado(
      [
        ...['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8'].map((id) => perfil(id, 'BALCAO', 'SEIS_UM', { setoresExtras: ['WHATSAPP'] })),
        ...['E1', 'E2', 'E3'].map((id) => perfil(id, 'ENTREGAS', 'SEIS_UM')),
      ],
      'CINCO_DOIS',
    );
  const turnos = gerarEscala({ inicio: INI, fim: FIM, perfis: equipe(), modelos, config, fixos: [] });
  const trabalhos = turnos.filter((t) => t.tipo === 'TRABALHO');
  const domingo = (d: string) => diaDaSemana(d) === 0;

  it('cada semana fecha nas 42h, e quem não trabalha no domingo faz 8h24 todo dia', () => {
    for (const p of equipe()) {
      for (const seg of semanas) {
        const dias = datasDoPeriodo(seg, somarDias(seg, 6));
        const doDia = (d: string) => turnos.find((t) => t.usuarioId === p.usuarioId && t.data === d)!;
        expect(dias.reduce((acc, d) => acc + minutosTrabalhados(doDia(d)), 0)).toBe(42 * 60);
        const trabalhados = dias.filter((d) => doDia(d).tipo === 'TRABALHO');
        expect(trabalhados).toHaveLength(5);
        if (!trabalhados.some(domingo)) trabalhados.forEach((d) => expect(minutosTrabalhados(doDia(d))).toBe(8 * 60 + 24));
      }
    }
  });

  it('na semana com domingo (fixo de 9h) a diferença sai dos outros quatro dias, sem passar de 8h24', () => {
    const comDomingo = trabalhos.filter((t) => domingo(t.data));
    expect(comDomingo.length).toBeGreaterThan(0);
    for (const dom of comDomingo) {
      expect(minutosTrabalhados(dom)).toBe(9 * 60);
      const seg = segundaDaSemana(dom.data);
      const outros = trabalhos.filter((t) => t.usuarioId === dom.usuarioId && segundaDaSemana(t.data) === seg && !domingo(t.data));
      expect(outros).toHaveLength(4);
      outros.forEach((t) => {
        expect(minutosTrabalhados(t)).toBeLessThanOrEqual(8 * 60 + 24);
        expect(minutosTrabalhados(t)).toBeGreaterThanOrEqual(8 * 60);
      });
    }
  });

  it('o intervalo é sempre de 1 hora nos dias comuns', () => {
    for (const t of trabalhos.filter((x) => !domingo(x.data))) expect(minutosDeIntervalo(t)).toBe(60);
  });

  it('ninguém sai para o almoço na mesma hora que outro colaborador', () => {
    const porDia = new Map<string, string[]>();
    for (const t of trabalhos.filter((x) => !domingo(x.data))) porDia.set(t.data, [...(porDia.get(t.data) ?? []), t.intervaloInicio!]);
    for (const [, inicios] of porDia) expect(new Set(inicios).size).toBe(inicios.length);
  });

  it('não gera conflito individual de jornada, descanso ou intervalo', () => {
    const graves = validarEscala({ inicio: INI, fim: FIM, turnos, perfis: equipe(), config }).filter(
      (c) => !['COBERTURA_INSUFICIENTE', 'SEM_COBERTURA', 'EXCESSO_COBERTURA', 'ABAIXO_CARGA', 'EDICAO_MANUAL', 'MODELO_TRABALHISTA', 'ALMOCO_SIMULTANEO'].includes(c.tipo),
    );
    expect(graves).toEqual([]);
  });

  it('o validador avisa quando dois colaboradores estão no intervalo ao mesmo tempo', () => {
    const a = trabalho('B1', '2026-08-04', '07:00', '16:24', 'BALCAO', ['11:00', '12:00']);
    const b = trabalho('B2', '2026-08-04', '08:00', '17:24', 'BALCAO', ['11:30', '12:30']);
    const sozinho = trabalho('B3', '2026-08-04', '08:00', '17:24', 'BALCAO', ['13:00', '14:00']);
    const perfis = [perfil('B1', 'BALCAO', 'CINCO_DOIS'), perfil('B2', 'BALCAO', 'CINCO_DOIS'), perfil('B3', 'BALCAO', 'CINCO_DOIS')];
    const avisos = validarEscala({ inicio: '2026-08-04', fim: '2026-08-04', turnos: [a, b, sozinho], perfis, config }).filter((c) => c.tipo === 'ALMOCO_SIMULTANEO');
    expect(avisos).toHaveLength(1);
    expect(avisos[0].mensagem).toMatch(/B1 e B2 \(11:30 às 12:00\)/);
    const separados = validarEscala({ inicio: '2026-08-04', fim: '2026-08-04', turnos: [a, sozinho], perfis, config }).filter((c) => c.tipo === 'ALMOCO_SIMULTANEO');
    expect(separados).toEqual([]);
  });
});

describe('Estágio (Lei 11.788/2008): 6h por dia e 30h por semana', () => {
  const cfg = { ...configPadrao(), diasFechados: [] };
  const estagiario = (extra: Partial<PerfilColaborador> = {}) =>
    perfil('EST', 'BALCAO', 'ESTAGIO', { cargo: 'Estagiário', cargaSemanalMin: 30 * 60, diasTrabalhoSemana: 5, ...extra });
  const gerarComEstagiario = (est: PerfilColaborador) => gerarEscala({ inicio: INICIO, fim: FIM, perfis: [...equipe(), est], modelos, config: cfg, fixos: [] }).filter((t) => t.usuarioId === 'EST');

  it('seg–sex com horário fixo: 6h líquidas por dia (6h15 com os 15 min de intervalo), 30h por semana, nunca sábado nem domingo', () => {
    const turnos = gerarComEstagiario(estagiario({ diasFolga: [0, 6], horarioFixo: true, horarioHabitual: { inicio: '07:00', fim: '13:15' } }));
    const trabalhados = turnos.filter((t) => t.tipo === 'TRABALHO');
    expect(trabalhados).toHaveLength(10);
    for (const t of trabalhados) {
      expect([0, 6]).not.toContain(diaDaSemana(t.data));
      expect(minutosTrabalhados(t)).toBe(6 * 60);
      expect(minutosDeIntervalo(t)).toBe(15);
    }
    expect(trabalhados.filter((t) => t.data <= '2026-12-13').reduce((acc, t) => acc + minutosTrabalhados(t), 0)).toBe(30 * 60);
    expect(validarEscala({ inicio: INICIO, fim: FIM, turnos: trabalhados, perfis: [estagiario({ diasFolga: [0, 6] })], config: cfg }).filter((c) => c.usuarioId === 'EST' && c.gravidade === 'ERRO')).toEqual([]);
  });

  it('no domingo não faz as 9h fixas da loja: o dia dele continua com no máximo 6h e a semana com no máximo 30h', () => {
    const turnos = gerarComEstagiario(estagiario({ diasFolga: [] }));
    const trabalhados = turnos.filter((t) => t.tipo === 'TRABALHO');
    expect(trabalhados.length).toBeGreaterThan(0);
    for (const t of trabalhados) expect(minutosTrabalhados(t)).toBeLessThanOrEqual(6 * 60);
    for (const segunda of [INICIO, '2026-12-14']) {
      const semana = trabalhados.filter((t) => segundaDaSemana(t.data) === segunda).reduce((acc, t) => acc + minutosTrabalhados(t), 0);
      expect(semana).toBeLessThanOrEqual(30 * 60);
    }
  });

  it('o gerador manda sobre o estagiário só dentro da lei: forçar 6x1 ou 12x36 na geração não muda o modelo dele', () => {
    const [est] = comModeloForcado([estagiario()], 'SEIS_UM');
    expect(est.modelo).toBe('ESTAGIO');
    expect(est.cargaSemanalMin).toBe(30 * 60);
  });

  it('avisa quando a carga cadastrada passa do limite da lei', () => {
    const r = configPadrao().regras;
    expect(avisosDoModelo({ nome: 'Jonas', modelo: 'ESTAGIO', cargaSemanalMin: 30 * 60, diasTrabalhoSemana: 5 }, r)).toEqual([]);
    expect(avisosDoModelo({ nome: 'Jonas', modelo: 'ESTAGIO', cargaSemanalMin: 40 * 60, diasTrabalhoSemana: 5 }, r).join(' ')).toMatch(/30h por semana.*Lei do Estágio/);
    expect(avisosDoModelo({ nome: 'Jonas', modelo: 'ESTAGIO', cargaSemanalMin: 30 * 60, diasTrabalhoSemana: 4 }, r).join(' ')).toMatch(/6h por dia/);
  });

  it('o validador barra turno de estagiário acima de 6h e semana acima de 30h', () => {
    const est = estagiario();
    const longo = validarEscala({ inicio: INICIO, fim: '2026-12-13', turnos: [trabalho('EST', '2026-12-08', '07:00', '14:15', 'BALCAO', ['10:00', '10:15'])], perfis: [est], config: cfg });
    expect(longo.some((c) => c.tipo === 'EXCESSO_HORAS_DIA' && c.gravidade === 'ERRO' && /Lei do Estágio/.test(c.mensagem))).toBe(true);
    const dias = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12'].map((d) => trabalho('EST', d, '07:00', '13:15', 'BALCAO', ['10:00', '10:15']));
    const semana = validarEscala({ inicio: INICIO, fim: '2026-12-13', turnos: dias, perfis: [est], config: cfg });
    expect(semana.some((c) => c.tipo === 'EXCESSO_HORAS_SEMANA' && c.gravidade === 'ERRO' && /Lei do Estágio/.test(c.mensagem))).toBe(true);
  });
});
