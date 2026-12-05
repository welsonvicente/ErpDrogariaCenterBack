import { analisarCapacidade } from './capacidade';
import { configPadrao } from './configPadrao';
import { PerfilColaborador, Setor } from './tipos';

const perfil = (id: string, setor: Setor, extra: Partial<PerfilColaborador> = {}): PerfilColaborador => ({
  usuarioId: id,
  nome: id,
  cargo: 'Teste',
  setorPrincipal: setor,
  setoresExtras: [],
  modelo: 'SEIS_UM',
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

/** Segunda 07/12/2026 a domingo 13/12/2026: uma semana completa. */
const INICIO = '2026-12-07';
const FIM = '2026-12-13';

const nomes = (prefixo: string, n: number) => Array.from({ length: n }, (_, i) => `${prefixo}${i + 1}`);

/** Equipe grande: 8 balconistas que também atendem WhatsApp e 4 entregadores. */
function equipeGrande(): PerfilColaborador[] {
  return [...nomes('B', 8).map((id) => perfil(id, 'BALCAO', { setoresExtras: ['WHATSAPP'] })), ...nomes('E', 4).map((id) => perfil(id, 'ENTREGAS'))];
}

describe('analisarCapacidade', () => {
  const config = configPadrao();

  it('soma o que a loja exige: mínimos por hora aberta, de segunda a domingo', () => {
    const r = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: equipeGrande(), config });
    // seg–sáb 14h abertas × (2 balcão + 1 whatsapp + 1 entregas) e domingo 9h × o mesmo
    const balcao = r.setores.find((s) => s.setor === 'BALCAO')!;
    expect(balcao.demandaMin).toBe((14 * 6 + 9) * 2 * 60);
    expect(r.demandaMin).toBe((14 * 6 + 9) * 4 * 60);
    expect(balcao.picoSimultaneo).toBe(2); // o reforço das 17h–20h é desejo, não mínimo: não entra na conta
  });

  it('diz que a equipe dá conta com folga quando sobra gente', () => {
    const r = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: equipeGrande(), config });
    expect(r.veredicto).toBe('FOLGADA');
    expect(r.faltaMin).toBe(0);
    expect(r.pessoasQueFaltam).toBe(0);
    expect(r.resumo).toMatch(/dá conta com folga/);
  });

  it('diz que não dá quando a equipe é pequena e quantas pessoas faltam', () => {
    const pouca = [perfil('B1', 'BALCAO'), perfil('B2', 'BALCAO'), perfil('E1', 'ENTREGAS')];
    const r = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: pouca, config });
    expect(r.veredicto).toBe('INSUFICIENTE');
    expect(r.faltaMin).toBeGreaterThan(0);
    expect(r.pessoasQueFaltam).toBeGreaterThanOrEqual(1);
    expect(r.resumo).toMatch(/não dá conta/);
    // 3 pessoas × 44h = 132h para 4 × 93h = 372h
    expect(r.capacidadeMin).toBe(3 * 44 * 60);
  });

  it('aponta o setor que ninguém cadastrado consegue atender', () => {
    const semEntregador = nomes('B', 8).map((id) => perfil(id, 'BALCAO', { setoresExtras: ['WHATSAPP'] }));
    const r = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: semEntregador, config });
    const entregas = r.setores.find((s) => s.setor === 'ENTREGAS')!;
    expect(entregas.veredicto).toBe('INSUFICIENTE');
    expect(entregas.pessoas).toBe(0);
    expect(entregas.mensagem).toMatch(/ninguém cadastrado/);
    expect(r.veredicto).toBe('INSUFICIENTE');
  });

  it('desconta férias do período: quem está fora não entrega horas', () => {
    const cheia = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: equipeGrande(), config });
    const comFerias = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: equipeGrande(), config, ausencias: [{ usuarioId: 'B1', dataInicio: '2026-12-07', dataFim: '2026-12-13' }] });
    expect(comFerias.capacidadeMin).toBe(cheia.capacidadeMin - 44 * 60);
    expect(comFerias.observacoes.join(' ')).toMatch(/B1 \(7 dia\(s\) fora\)/);
  });

  it('desconta só os dias de ausência dentro do período (proporcional)', () => {
    const r = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: [perfil('B1', 'BALCAO')], config, ausencias: [{ usuarioId: 'B1', dataInicio: '2026-12-10', dataFim: '2026-12-20' }] });
    // 3 dias presentes de 7: 3/7 de 44h
    expect(r.capacidadeMin).toBe(Math.round((44 * 60 * 3) / 7));
  });

  it('ignora quem está inativo, de férias no cadastro ou afastado (ativo = false)', () => {
    const r = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: [perfil('B1', 'BALCAO'), perfil('B2', 'BALCAO', { ativo: false })], config });
    expect(r.pessoas).toBe(1);
    expect(r.capacidadeMin).toBe(44 * 60);
  });

  it('detecta setor dividido: balcão e WhatsApp dividem as mesmas pessoas e juntos passam da capacidade', () => {
    // 3 pessoas fazem balcão+whatsapp (3×44h = 132h) para 93h×2 + 93h = 279h de balcão+whatsapp; entregas tem sobra
    const dividido = [...nomes('B', 3).map((id) => perfil(id, 'BALCAO', { setoresExtras: ['WHATSAPP'] })), ...nomes('E', 6).map((id) => perfil(id, 'ENTREGAS'))];
    const r = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: dividido, config });
    expect(r.veredicto).toBe('INSUFICIENTE');
    expect(r.faltaMin).toBeGreaterThan(0);
    const entregas = r.setores.find((s) => s.setor === 'ENTREGAS')!;
    expect(entregas.veredicto).not.toBe('INSUFICIENTE');
  });

  it('avisa quando um setor depende de uma pessoa só', () => {
    const r = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: [...nomes('B', 8).map((id) => perfil(id, 'BALCAO', { setoresExtras: ['WHATSAPP'] })), perfil('E1', 'ENTREGAS')], config });
    expect(r.observacoes.join(' ')).toMatch(/Entregas depende só de E1/);
  });

  it('marca como justa uma equipe que fecha a conta com menos de 10% de margem', () => {
    // cada setor com gente própria e carga ~5% acima do exigido: 186h de balcão, 93h de WhatsApp e 93h de entregas por semana
    const justa = [
      ...nomes('B', 6).map((id) => perfil(id, 'BALCAO', { cargaSemanalMin: 32.5 * 60 })),
      ...nomes('W', 4).map((id) => perfil(id, 'WHATSAPP', { cargaSemanalMin: 24.5 * 60 })),
      ...nomes('E', 4).map((id) => perfil(id, 'ENTREGAS', { cargaSemanalMin: 24.5 * 60 })),
    ];
    const r = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: justa, config });
    expect(r.faltaMin).toBe(0);
    expect(r.veredicto).toBe('JUSTA');
    expect(r.resumo).toMatch(/por pouco/);
  });

  it('sem ninguém cadastrado, manda cadastrar a equipe', () => {
    const r = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: [], config });
    expect(r.veredicto).toBe('INSUFICIENTE');
    expect(r.resumo).toMatch(/Cadastre a equipe/);
  });

  it('a garantia de cobertura entra na conta: com mínimos zerados ainda exige 1 pessoa por setor aberto', () => {
    const zerada = { ...config, minimos: { semana: { BALCAO: {}, WHATSAPP: {}, ENTREGAS: {} }, domingo: { BALCAO: {}, WHATSAPP: {}, ENTREGAS: {} } }, reforcos: [] };
    const r = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: equipeGrande(), config: zerada });
    expect(r.setores.find((s) => s.setor === 'ENTREGAS')!.demandaMin).toBe((14 * 6 + 9) * 60);
    const sem = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: equipeGrande(), config: { ...zerada, garantirCobertura: false } });
    expect(sem.demandaMin).toBe(0);
  });

  it('o modelo forçado muda a carga considerada (5x2 usa a carga do 5x2)', () => {
    const cinco = analisarCapacidade({ inicio: INICIO, fim: FIM, perfis: [perfil('B1', 'BALCAO', { modelo: 'CINCO_DOIS', cargaSemanalMin: 42 * 60 })], config });
    expect(cinco.capacidadeMin).toBe(42 * 60);
  });
});
