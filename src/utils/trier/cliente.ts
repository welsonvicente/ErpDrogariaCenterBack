/**
 * Cliente da API de integração do SGF (Trier). Só leitura (GET).
 *
 * Segue as "Orientações aos parceiros integradores" da Trier: o servidor da farmácia é um PC comum, então
 *  - uma requisição por vez (fila interna) e um intervalo mínimo entre inícios de chamadas;
 *  - timeout de conexão/resposta e novas tentativas SÓ para leitura, com espera crescente e variação aleatória;
 *  - 429 / `Retry-After` respeitados; erros de validação (400) e de acesso (401/403) não são repetidos.
 *
 * Base: `http://IP:4647/sgfpod1` — o prefixo `/rest` é acrescentado aqui (aceita a base já com `/rest`).
 */

export class ErroTrier extends Error {
  constructor(
    mensagem: string,
    /** Status HTTP quando a Trier chegou a responder; undefined = falha de rede/timeout. */
    public readonly status?: number,
    /** Vale tentar de novo? (rede, timeout, 429, 5xx) */
    public readonly transitorio = false,
  ) {
    super(mensagem);
    this.name = 'ErroTrier';
  }
}

export interface OpcoesClienteTrier {
  urlBase: string;
  token: string;
  /** Intervalo mínimo entre o INÍCIO de duas chamadas. Padrão 250 ms (≈ 4 por segundo). */
  intervaloMinMs?: number;
  timeoutMs?: number;
  /** Total de tentativas por chamada (a primeira conta). Padrão 3. */
  maxTentativas?: number;
  /** Espera base do backoff. Padrão 1000 ms. */
  esperaBaseMs?: number;
  /** Injetáveis para teste. */
  fetchImpl?: typeof fetch;
  esperar?: (ms: number) => Promise<void>;
  /** Chamado quando uma chamada vai ser repetida (para log). */
  aoTentarDeNovo?: (info: { caminho: string; tentativa: number; motivo: string; esperaMs: number }) => void;
}

/** Lista = parâmetro repetido (`codigo=1&codigo=2`), que é como a API aceita "múltiplos valores". */
export type ParametrosTrier = Record<string, string | number | boolean | null | undefined | Array<string | number>>;

const dormir = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Normaliza o que o usuário digitou: sem espaços, sem barra no fim, sem `/rest` repetido. Lança se não for http(s). */
export function normalizarUrlBase(entrada: string): string {
  let texto = entrada.trim();
  if (!/^https?:\/\//i.test(texto)) texto = `http://${texto}`;
  let url: URL;
  try {
    url = new URL(texto);
  } catch {
    throw new ErroTrier('Endereço do servidor Trier inválido.');
  }
  if (url.username || url.password) throw new ErroTrier('Não coloque usuário/senha no endereço; o acesso é pelo token.');
  if (!url.hostname) throw new ErroTrier('Endereço do servidor Trier inválido.');
  let caminho = url.pathname.replace(/\/+$/, '');
  caminho = caminho.replace(/\/rest$/i, '');
  return `${url.protocol}//${url.host}${caminho}`;
}

/** Data/hora no formato que a API pede: ISO 8601 com fuso de Brasília (sem horário de verão desde 2019). */
export function isoBrasilia(data: Date): string {
  const local = new Date(data.getTime() - 3 * 3600 * 1000);
  return `${local.toISOString().slice(0, 19)}-0300`;
}

export class ClienteTrier {
  private readonly urlBase: string;
  private readonly token: string;
  private readonly intervaloMinMs: number;
  private readonly timeoutMs: number;
  private readonly maxTentativas: number;
  private readonly esperaBaseMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly esperar: (ms: number) => Promise<void>;
  private readonly aoTentarDeNovo?: OpcoesClienteTrier['aoTentarDeNovo'];

  /** Fila: cada chamada só começa quando a anterior terminou (uma por vez por farmácia). */
  private fila: Promise<unknown> = Promise.resolve();
  private ultimoInicio = 0;

  constructor(opcoes: OpcoesClienteTrier) {
    this.urlBase = normalizarUrlBase(opcoes.urlBase);
    this.token = opcoes.token.trim();
    this.intervaloMinMs = opcoes.intervaloMinMs ?? 250;
    this.timeoutMs = opcoes.timeoutMs ?? 60_000;
    this.maxTentativas = Math.max(1, opcoes.maxTentativas ?? 3);
    this.esperaBaseMs = opcoes.esperaBaseMs ?? 1000;
    this.fetchImpl = opcoes.fetchImpl ?? fetch;
    this.esperar = opcoes.esperar ?? dormir;
    this.aoTentarDeNovo = opcoes.aoTentarDeNovo;
  }

  /** GET de um caminho `/integracao/...`. Devolve o JSON já convertido. */
  obter<T = unknown>(caminho: string, parametros: ParametrosTrier = {}): Promise<T> {
    const execucao = this.fila.then(() => this.executar<T>(caminho, parametros));
    // a fila segue mesmo se esta chamada falhar
    this.fila = execucao.catch(() => undefined);
    return execucao;
  }

  /**
   * Percorre uma consulta paginada (`primeiroRegistro` + `quantidadeRegistros`) até a última página, mantendo
   * os mesmos filtros (datas fixas) em todas as páginas.
   */
  async *paginas<T = unknown>(caminho: string, parametros: ParametrosTrier = {}, tamanho = 500, maxPaginas = 5000): AsyncGenerator<T[]> {
    for (let pagina = 0; pagina < maxPaginas; pagina++) {
      const resposta = await this.obter<unknown>(caminho, { ...parametros, primeiroRegistro: pagina * tamanho, quantidadeRegistros: tamanho });
      const itens = (Array.isArray(resposta) ? resposta : resposta == null ? [] : [resposta]) as T[];
      if (itens.length > 0) yield itens;
      if (itens.length < tamanho) return;
    }
    throw new ErroTrier(`Consulta ${caminho} passou de ${maxPaginas} páginas; interrompida por segurança.`);
  }

  async todos<T = unknown>(caminho: string, parametros: ParametrosTrier = {}, tamanho = 500): Promise<T[]> {
    const lista: T[] = [];
    for await (const pagina of this.paginas<T>(caminho, parametros, tamanho)) lista.push(...pagina);
    return lista;
  }

  private urlDe(caminho: string, parametros: ParametrosTrier): string {
    const busca = new URLSearchParams();
    for (const [chave, valor] of Object.entries(parametros)) {
      if (valor === undefined || valor === null || valor === '') continue;
      if (Array.isArray(valor)) valor.forEach((v) => busca.append(chave, String(v)));
      else busca.set(chave, String(valor));
    }
    const texto = busca.toString();
    return `${this.urlBase}/rest${caminho.startsWith('/') ? caminho : `/${caminho}`}${texto ? `?${texto}` : ''}`;
  }

  private async executar<T>(caminho: string, parametros: ParametrosTrier): Promise<T> {
    let ultimoErro: ErroTrier | null = null;
    for (let tentativa = 1; tentativa <= this.maxTentativas; tentativa++) {
      const agora = Date.now();
      const espera = this.ultimoInicio + this.intervaloMinMs - agora;
      if (espera > 0) await this.esperar(espera);
      this.ultimoInicio = Date.now();
      try {
        return await this.umaChamada<T>(caminho, parametros);
      } catch (erro) {
        const e = erro instanceof ErroTrier ? erro : new ErroTrier(erro instanceof Error ? erro.message : 'Falha desconhecida.', undefined, true);
        ultimoErro = e;
        if (!e.transitorio || tentativa === this.maxTentativas) throw e;
        const sugerida = (e as ErroTrier & { retryAfterMs?: number }).retryAfterMs;
        const exponencial = this.esperaBaseMs * 2 ** (tentativa - 1);
        const esperaMs = sugerida ?? Math.round(exponencial / 2 + Math.random() * (exponencial / 2));
        this.aoTentarDeNovo?.({ caminho, tentativa, motivo: e.message, esperaMs });
        await this.esperar(esperaMs);
      }
    }
    throw ultimoErro ?? new ErroTrier('Falha ao consultar o Trier.');
  }

  private async umaChamada<T>(caminho: string, parametros: ParametrosTrier): Promise<T> {
    const controle = new AbortController();
    const relogio = setTimeout(() => controle.abort(), this.timeoutMs);
    let resposta: Response;
    try {
      resposta = await this.fetchImpl(this.urlDe(caminho, parametros), {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' },
        signal: controle.signal,
      });
    } catch (erro) {
      const abortou = controle.signal.aborted;
      throw new ErroTrier(
        abortou
          ? `O servidor da farmácia não respondeu em ${Math.round(this.timeoutMs / 1000)} s.`
          : `Não foi possível conectar ao servidor Trier (${erro instanceof Error ? erro.message : 'erro de rede'}).`,
        undefined,
        true,
      );
    } finally {
      clearTimeout(relogio);
    }

    if (resposta.ok) {
      const texto = await resposta.text();
      if (!texto.trim()) return [] as unknown as T;
      try {
        return JSON.parse(texto) as T;
      } catch {
        throw new ErroTrier('O servidor respondeu algo que não é JSON — confira o endereço (deve terminar em /sgfpod1, sem /rest).', resposta.status);
      }
    }

    const detalhe = (await resposta.text().catch(() => '')).slice(0, 200).replace(/\s+/g, ' ').trim();
    if (resposta.status === 401 || resposta.status === 403) throw new ErroTrier('O Trier recusou o token (acesso não autorizado). Confira o token informado.', resposta.status);
    if (resposta.status === 400) throw new ErroTrier(`O Trier recusou a consulta (400)${detalhe ? `: ${detalhe}` : '.'}`, 400);
    if (resposta.status === 404) throw new ErroTrier('Endereço não encontrado no servidor Trier (404). Confira a URL base — o caminho costuma ser /sgfpod1.', 404);
    const erro = new ErroTrier(`O Trier respondeu ${resposta.status}${detalhe ? `: ${detalhe}` : '.'}`, resposta.status, resposta.status === 429 || resposta.status >= 500);
    const retryAfter = Number(resposta.headers.get('retry-after'));
    if (Number.isFinite(retryAfter) && retryAfter > 0) (erro as ErroTrier & { retryAfterMs?: number }).retryAfterMs = Math.min(retryAfter, 120) * 1000;
    throw erro;
  }
}
