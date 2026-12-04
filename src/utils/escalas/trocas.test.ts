import { aplicarPedido, comMudancas, PedidoDeTroca } from './trocas';
import { Turno } from './tipos';

const trab = (usuarioId: string, data: string, inicio: string, fim: string, extra: Partial<Turno> = {}): Turno => ({
  usuarioId,
  data,
  tipo: 'TRABALHO',
  inicio,
  fim,
  intervaloInicio: '11:00',
  intervaloFim: '12:00',
  setor: 'BALCAO',
  funcao: null,
  cobrindoUsuarioId: null,
  reforco: false,
  modeloNome: null,
  origem: 'AUTO',
  observacao: null,
  ...extra,
});
const folga = (usuarioId: string, data: string): Turno => ({ ...trab(usuarioId, data, '00:00', '00:00'), tipo: 'FOLGA', inicio: null, fim: null, intervaloInicio: null, intervaloFim: null, setor: null });

const pedido = (extra: Partial<PedidoDeTroca>): PedidoDeTroca => ({ tipo: 'FOLGA', solicitanteId: 'U', destinatarioId: null, dataOrigem: 'A', dataDestino: null, inicioDesejado: null, fimDesejado: null, ...extra });

describe('pedidos de troca', () => {
  const A = '2026-12-08';
  const B = '2026-12-09';

  it('FOLGA: só quem trabalha no dia pode folgar', () => {
    const turnos = [trab('U', A, '07:00', '15:00'), folga('U', B)];
    const ok = aplicarPedido(pedido({ tipo: 'FOLGA', dataOrigem: A }), turnos);
    expect(ok).toMatchObject({ ok: true });
    if (ok.ok) expect(ok.mudancas[0].depois).toMatchObject({ tipo: 'FOLGA', origem: 'TROCA', inicio: null });
    expect(aplicarPedido(pedido({ tipo: 'FOLGA', dataOrigem: B }), turnos)).toMatchObject({ ok: false });
  });

  it('AUSENCIA: cobre o intervalo de datas que existem na escala', () => {
    const turnos = [trab('U', A, '07:00', '15:00'), trab('U', B, '07:00', '15:00')];
    const r = aplicarPedido(pedido({ tipo: 'AUSENCIA', dataOrigem: A, dataDestino: '2026-12-11', motivo: 'Atestado' }), turnos);
    expect(r.ok && r.mudancas.map((m) => [m.data, m.depois.tipo])).toEqual([
      [A, 'AUSENCIA'],
      [B, 'AUSENCIA'],
    ]);
    expect(aplicarPedido(pedido({ tipo: 'AUSENCIA', dataOrigem: '2027-05-01' }), turnos)).toMatchObject({ ok: false });
  });

  it('HORARIO: troca o horário e reposiciona o intervalo se ele sair do turno', () => {
    const turnos = [trab('U', A, '07:00', '15:00')];
    const r = aplicarPedido(pedido({ tipo: 'HORARIO', dataOrigem: A, inicioDesejado: '13:00', fimDesejado: '21:00' }), turnos);
    expect(r.ok && r.mudancas[0].depois).toMatchObject({ inicio: '13:00', fim: '21:00', intervaloInicio: '16:30', intervaloFim: '17:30' });
    expect(aplicarPedido(pedido({ tipo: 'HORARIO', dataOrigem: A, inicioDesejado: '15:00', fimDesejado: '10:00' }), turnos)).toMatchObject({ ok: false });
  });

  it('TURNO: os dois trabalham no dia e trocam horário e setor', () => {
    const turnos = [trab('U', A, '07:00', '15:00'), trab('C', A, '13:00', '21:00', { setor: 'WHATSAPP' })];
    const r = aplicarPedido(pedido({ tipo: 'TURNO', destinatarioId: 'C', dataOrigem: A }), turnos);
    expect(r.ok && r.mudancas).toHaveLength(2);
    if (r.ok) {
      expect(r.mudancas.find((m) => m.usuarioId === 'U')?.depois).toMatchObject({ inicio: '13:00', setor: 'WHATSAPP', usuarioId: 'U' });
      expect(r.mudancas.find((m) => m.usuarioId === 'C')?.depois).toMatchObject({ inicio: '07:00', setor: 'BALCAO', usuarioId: 'C' });
    }
    expect(aplicarPedido(pedido({ tipo: 'TURNO', destinatarioId: 'C', dataOrigem: A }), [trab('U', A, '07:00', '15:00'), folga('C', A)])).toMatchObject({ ok: false });
  });

  it('SUBSTITUICAO: o colega de folga cobre e fica marcado como substituto', () => {
    const turnos = [trab('U', A, '07:00', '15:00', { setor: 'ENTREGAS' }), folga('C', A)];
    const r = aplicarPedido(pedido({ tipo: 'SUBSTITUICAO', destinatarioId: 'C', dataOrigem: A }), turnos);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.mudancas.find((m) => m.usuarioId === 'U')?.depois.tipo).toBe('FOLGA');
      expect(r.mudancas.find((m) => m.usuarioId === 'C')?.depois).toMatchObject({ tipo: 'TRABALHO', setor: 'ENTREGAS', funcao: 'SUBSTITUTO', cobrindoUsuarioId: 'U' });
    }
    expect(aplicarPedido(pedido({ tipo: 'SUBSTITUICAO', destinatarioId: 'C', dataOrigem: A }), [trab('U', A, '07:00', '15:00'), trab('C', A, '07:00', '15:00')])).toMatchObject({ ok: false });
  });

  it('DIA: troca de dia de trabalho por dia de folga entre dois colegas', () => {
    const turnos = [trab('U', A, '07:00', '15:00'), folga('U', B), folga('C', A), trab('C', B, '13:00', '21:00')];
    const r = aplicarPedido(pedido({ tipo: 'DIA', destinatarioId: 'C', dataOrigem: A, dataDestino: B }), turnos);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.mudancas).toHaveLength(4);
    const depois = comMudancas(turnos, r.mudancas);
    const de = (u: string, d: string) => depois.find((t) => t.usuarioId === u && t.data === d)!;
    expect(de('U', A).tipo).toBe('FOLGA');
    expect(de('U', B)).toMatchObject({ tipo: 'TRABALHO', inicio: '13:00' });
    expect(de('C', A)).toMatchObject({ tipo: 'TRABALHO', inicio: '07:00' });
    expect(de('C', B).tipo).toBe('FOLGA');
    // a original não foi alterada
    expect(turnos[0].tipo).toBe('TRABALHO');
    // exige as 4 condições
    expect(aplicarPedido(pedido({ tipo: 'DIA', destinatarioId: 'C', dataOrigem: A, dataDestino: B }), [trab('U', A, '07:00', '15:00'), trab('U', B, '07:00', '15:00'), folga('C', A), trab('C', B, '13:00', '21:00')])).toMatchObject({ ok: false });
    expect(aplicarPedido(pedido({ tipo: 'DIA', destinatarioId: 'C', dataOrigem: A, dataDestino: A }), turnos)).toMatchObject({ ok: false });
  });
});
