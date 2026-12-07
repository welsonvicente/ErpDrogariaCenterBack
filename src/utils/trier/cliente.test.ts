import { ClienteTrier, ErroTrier, isoBrasilia, normalizarUrlBase } from './cliente';

const resposta = (corpo: unknown, status = 200, cabecalhos: Record<string, string> = {}) =>
  new Response(typeof corpo === 'string' ? corpo : JSON.stringify(corpo), { status, headers: cabecalhos });

const semEspera = { esperar: async () => undefined, intervaloMinMs: 0 };

describe('normalizarUrlBase', () => {
  it('aceita IP sem protocolo, tira barra final e /rest, preserva a porta e o contexto', () => {
    expect(normalizarUrlBase('200.1.2.3:4647/sgfpod1/')).toBe('http://200.1.2.3:4647/sgfpod1');
    expect(normalizarUrlBase(' https://loja.exemplo.com.br:4647/sgfpod1/rest ')).toBe('https://loja.exemplo.com.br:4647/sgfpod1');
  });
  it('recusa usuário/senha no endereço e texto sem sentido', () => {
    expect(() => normalizarUrlBase('http://admin:123@10.0.0.1:4647/sgfpod1')).toThrow(/token/);
    expect(() => normalizarUrlBase('http://')).toThrow(ErroTrier);
  });
});

describe('isoBrasilia', () => {
  it('escreve a data no fuso -03:00 no formato da API (offset sem dois-pontos)', () => {
    expect(isoBrasilia(new Date('2026-10-01T11:00:00Z'))).toBe('2026-10-01T08:00:00-0300');
    expect(isoBrasilia(new Date('2026-10-01T01:30:00Z'))).toBe('2026-09-30T22:30:00-0300');
  });
});

describe('ClienteTrier', () => {
  it('monta a URL com /rest, manda o Bearer e ignora parâmetros vazios', async () => {
    const chamadas: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      chamadas.push({ url, headers: init.headers as Record<string, string> });
      return resposta([{ codigo: 1 }]);
    }) as unknown as typeof fetch;
    const cliente = new ClienteTrier({ urlBase: '10.0.0.5:4647/sgfpod1', token: ' abc ', fetchImpl, ...semEspera });
    const dados = await cliente.obter('/integracao/produto/obter-v1', { ativo: true, codigo: undefined, nome: '', primeiroRegistro: 0 });
    expect(dados).toEqual([{ codigo: 1 }]);
    expect(chamadas[0].url).toBe('http://10.0.0.5:4647/sgfpod1/rest/integracao/produto/obter-v1?ativo=true&primeiroRegistro=0');
    expect(chamadas[0].headers.Authorization).toBe('Bearer abc');
  });

  it('repete em 500 e 429 (respeitando Retry-After) e devolve o resultado', async () => {
    const respostas = [resposta('erro', 500), resposta('devagar', 429, { 'retry-after': '2' }), resposta([{ ok: 1 }])];
    const esperas: number[] = [];
    const cliente = new ClienteTrier({ urlBase: 'http://x/sgfpod1', token: 't', fetchImpl: (async () => respostas.shift()!) as unknown as typeof fetch, intervaloMinMs: 0, esperar: async (ms) => void esperas.push(ms) });
    await expect(cliente.obter('/a')).resolves.toEqual([{ ok: 1 }]);
    expect(esperas).toContain(2000);
  });

  it('não repete 401 (token recusado) nem 400, e desiste depois de 3 tentativas em erro de rede', async () => {
    let n = 0;
    const naoRepete = new ClienteTrier({ urlBase: 'http://x', token: 't', fetchImpl: (async () => (n++, resposta('no', 401))) as unknown as typeof fetch, ...semEspera });
    await expect(naoRepete.obter('/a')).rejects.toMatchObject({ status: 401, message: expect.stringMatching(/token/) });
    expect(n).toBe(1);

    let m = 0;
    const rede = new ClienteTrier({ urlBase: 'http://x', token: 't', fetchImpl: (async () => { m++; throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch, ...semEspera });
    await expect(rede.obter('/a')).rejects.toThrow(/ECONNREFUSED/);
    expect(m).toBe(3);
  });

  it('faz uma chamada por vez, na ordem em que foram pedidas', async () => {
    let simultaneas = 0;
    let maior = 0;
    const ordem: string[] = [];
    const fetchImpl = (async (url: string) => {
      simultaneas++;
      maior = Math.max(maior, simultaneas);
      await new Promise((r) => setTimeout(r, 5));
      ordem.push(url.slice(-1));
      simultaneas--;
      return resposta([]);
    }) as unknown as typeof fetch;
    const cliente = new ClienteTrier({ urlBase: 'http://x', token: 't', fetchImpl, ...semEspera });
    await Promise.all([cliente.obter('/a'), cliente.obter('/b'), cliente.obter('/c')]);
    expect(maior).toBe(1);
    expect(ordem).toEqual(['a', 'b', 'c']);
  });

  it('percorre as páginas mantendo os filtros e para na página incompleta', async () => {
    const urls: string[] = [];
    const base = Array.from({ length: 5 }, (_, i) => ({ codigo: i }));
    const fetchImpl = (async (url: string) => {
      urls.push(url);
      const busca = new URL(url).searchParams;
      const de = Number(busca.get('primeiroRegistro'));
      return resposta(base.slice(de, de + Number(busca.get('quantidadeRegistros'))));
    }) as unknown as typeof fetch;
    const cliente = new ClienteTrier({ urlBase: 'http://x', token: 't', fetchImpl, ...semEspera });
    const todos = await cliente.todos<{ codigo: number }>('/p', { dataInicial: '2026-10-01T00:00:00-0300' }, 2);
    expect(todos.map((p) => p.codigo)).toEqual([0, 1, 2, 3, 4]);
    expect(urls).toHaveLength(3);
    expect(urls.every((u) => u.includes('dataInicial=2026-10-01T00%3A00%3A00-0300'))).toBe(true);
  });

  it('aceita resposta de objeto único e resposta vazia', async () => {
    const respostas = [resposta({ codigo: 9 }), resposta('')];
    const cliente = new ClienteTrier({ urlBase: 'http://x', token: 't', fetchImpl: (async () => respostas.shift()!) as unknown as typeof fetch, ...semEspera });
    expect(await cliente.todos('/f')).toEqual([{ codigo: 9 }]);
    expect(await cliente.todos('/f')).toEqual([]);
  });

  it('avisa quando o servidor devolve algo que não é JSON (URL errada)', async () => {
    const cliente = new ClienteTrier({ urlBase: 'http://x', token: 't', fetchImpl: (async () => resposta('<html>oi</html>')) as unknown as typeof fetch, ...semEspera });
    await expect(cliente.obter('/a')).rejects.toThrow(/não é JSON/);
  });
});

describe('ClienteTrier: listas de valores', () => {
  it('repete o parâmetro para cada valor (codigo=1&codigo=2)', async () => {
    const urls: string[] = [];
    const fetchImpl = (async (url: string) => (urls.push(url), resposta([]))) as unknown as typeof fetch;
    const cliente = new ClienteTrier({ urlBase: 'http://x', token: 't', fetchImpl, ...semEspera });
    await cliente.obter('/integracao/produto/obter-v1', { codigo: [8, 45981], ativo: true });
    expect(urls[0]).toContain('codigo=8&codigo=45981&ativo=true');
  });
});
