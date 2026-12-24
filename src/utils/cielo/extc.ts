/**
 * Cliente da API EXTC (Extrato Eletrônico) da Cielo — parte "de protocolo", sem banco de dados.
 *
 * Como a Cielo exige (manuais "Integração com as APIs do EXTC" e "Geração de Link para Arquivos EDI"):
 *  1. mTLS: TODA chamada (inclusive a do token) usa o certificado que a Cielo assinou para o nosso CSR.
 *  2. Token OAuth2 `client_credentials` (client_id + client_secret), válido ~10 min.
 *  3. `POST .../v1/link/generate` devolve links TEMPORÁRIOS (minutos) para baixar os arquivos EDI.
 *  4. Cabeçalho `X-Signature` = base64(HMAC-SHA256(chave HMAC como texto UTF-8, corpo JSON exato em UTF-8)).
 *     Se um byte do corpo mudar depois de assinado, a Cielo responde 401 "Invalid HMAC".
 *
 * NADA aqui registra nem devolve segredos (secret, chave HMAC, token, chave privada) em mensagens de erro.
 */
import crypto from 'crypto';
import https from 'https';

export type AmbienteCielo = 1 | 2;

export const URLS_CIELO: Record<AmbienteCielo, { token: string; links: string }> = {
  1: {
    token: 'https://api-internet.cielo.com.br/cielo-security-sys-web/oauth/v2/MulesoftPRD/protocol/openid-connect/token',
    links: 'https://api-internet.cielo.com.br/cielo-extc-serv-edi-link-exp-external/extc-serv-edi-link-external/v1/link/generate',
  },
  2: {
    token: 'https://apihml-internet.cielo.com.br/cielo-security-sys-web-hml/oauth/v2/MulesoftHML/protocol/openid-connect/token',
    links: 'https://apihml-internet.cielo.com.br/cielo-extc-serv-edi-link-exp-sandbox/extc-serv-edi-link-external/v1/link/generate',
  },
};

/** Tipos de arquivo do Extrato Eletrônico (campo `fileType`). */
export const TIPOS_ARQUIVO_CIELO = { VENDAS: 3, PAGAMENTOS: 4, SALDO: 9, NRC: 15, PIX: 16 } as const;
export type TipoArquivoCielo = (typeof TIPOS_ARQUIVO_CIELO)[keyof typeof TIPOS_ARQUIVO_CIELO];
export const NOMES_TIPO_ARQUIVO: Record<number, string> = { 3: 'Vendas (Captura e Previsão)', 4: 'Pagamentos (Liquidação)', 9: 'Saldo em aberto', 15: 'Negociação de recebíveis (NRC)', 16: 'PIX' };

/** D = diário, R = reprocessamento, M = mensal. */
export type ProcessoCielo = 'D' | 'R' | 'M';

export class ErroCielo extends Error {
  constructor(
    mensagem: string,
    /** Vale tentar de novo (rede, timeout, 5xx, 429)? */
    public readonly transitorio = false,
    public readonly status?: number,
    /** Classificação para a tela explicar o que corrigir. */
    public readonly causa?: 'certificado' | 'credenciais' | 'assinatura' | 'parametros' | 'link',
  ) {
    super(mensagem);
    this.name = 'ErroCielo';
  }
}

// ------------------------------------------------------------------ assinatura

/** base64(HMAC-SHA256(chave UTF-8, corpo UTF-8)) — exatamente o exemplo em Java do manual da Cielo. */
export function assinarCorpo(chaveHmac: string, corpo: string): string {
  return crypto.createHmac('sha256', Buffer.from(chaveHmac, 'utf8')).update(Buffer.from(corpo, 'utf8')).digest('base64');
}

export interface ParametrosLinks {
  merchantCode: string;
  fileType: number[];
  processType: ProcessoCielo[];
  /** aaaa-mm-dd */
  startDate: string;
  endDate: string;
}

/** O corpo é montado UMA vez; a mesma string é assinada e enviada (nunca reserialize entre uma coisa e outra). */
export function montarCorpoLinks(p: ParametrosLinks): string {
  return JSON.stringify({ merchantCode: p.merchantCode, fileType: p.fileType, processType: p.processType, startDate: p.startDate, endDate: p.endDate });
}

// ------------------------------------------------------------------- transporte

export interface RequisicaoCielo {
  url: string;
  metodo: 'POST';
  cabecalhos: Record<string, string>;
  corpo: string;
  certPem: string;
  keyPem: string;
  timeoutMs: number;
}
export type TransporteCielo = (requisicao: RequisicaoCielo) => Promise<{ status: number; corpo: string }>;

/** Transporte real: HTTPS com certificado de cliente. A verificação do servidor fica SEMPRE ligada (autoridades do Node). */
export const transporteMtls: TransporteCielo = (requisicao) =>
  new Promise((resolve, reject) => {
    const url = new URL(requisicao.url);
    const corpo = Buffer.from(requisicao.corpo, 'utf8');
    const req = https.request(
      {
        method: requisicao.metodo,
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        cert: requisicao.certPem,
        key: requisicao.keyPem,
        minVersion: 'TLSv1.2',
        timeout: requisicao.timeoutMs,
        headers: { ...requisicao.cabecalhos, 'Content-Length': corpo.length },
      },
      (res) => {
        const partes: Buffer[] = [];
        res.on('data', (parte: Buffer) => partes.push(parte));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, corpo: Buffer.concat(partes).toString('utf8') }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('tempo esgotado')));
    req.on('error', (erro) => reject(erro));
    req.end(corpo);
  });

export interface MaterialMtls {
  certPem: string;
  keyPem: string;
}

export interface OpcoesChamada {
  transporte?: TransporteCielo;
  timeoutMs?: number;
  /** Para testes: outros endereços no lugar dos oficiais. */
  urls?: { token: string; links: string };
}

const lerJson = (texto: string): Record<string, unknown> => {
  try {
    const valor = JSON.parse(texto) as unknown;
    return valor && typeof valor === 'object' && !Array.isArray(valor) ? (valor as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** Texto curto do que a Cielo respondeu (sem eco de segredos: só campos de erro conhecidos). */
function detalheDoErro(corpo: Record<string, unknown>): string {
  const partes = [corpo.errorMessage, corpo.reason, corpo.error_description, corpo.error, corpo.message]
    .filter((v): v is string => typeof v === 'string' && v.trim() !== '')
    .map((v) => v.trim().slice(0, 160));
  return partes[0] ?? '';
}

async function enviar(requisicao: RequisicaoCielo, transporte: TransporteCielo): Promise<{ status: number; corpo: Record<string, unknown> }> {
  let resposta: { status: number; corpo: string };
  try {
    resposta = await transporte(requisicao);
  } catch (erro) {
    const mensagem = erro instanceof Error ? erro.message : 'erro de rede';
    // Erro de certificado aparece aqui como falha de TLS (o servidor derruba a conexão sem HTTP).
    if (/certificate|handshake|alert|ssl|tls/i.test(mensagem)) {
      throw new ErroCielo(`A Cielo recusou a conexão segura (${mensagem}). Confira se o certificado mTLS assinado e a chave privada são do ambiente certo.`, false, undefined, 'certificado');
    }
    throw new ErroCielo(`Não foi possível falar com a Cielo (${mensagem}).`, true);
  }
  return { status: resposta.status, corpo: lerJson(resposta.corpo) };
}

// ----------------------------------------------------------------------- token

export interface TokenCielo {
  accessToken: string;
  /** Instante (ms) em que expira. */
  expiraEm: number;
}

export async function obterToken(ambiente: AmbienteCielo, credenciais: { clientId: string; clientSecret: string }, material: MaterialMtls, opcoes: OpcoesChamada = {}): Promise<TokenCielo> {
  const corpo = new URLSearchParams({ client_id: credenciais.clientId, client_secret: credenciais.clientSecret, grant_type: 'client_credentials' }).toString();
  const { status, corpo: json } = await enviar(
    {
      url: (opcoes.urls ?? URLS_CIELO[ambiente]).token,
      metodo: 'POST',
      cabecalhos: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      corpo,
      certPem: material.certPem,
      keyPem: material.keyPem,
      timeoutMs: opcoes.timeoutMs ?? 30_000,
    },
    opcoes.transporte ?? transporteMtls,
  );
  if (status === 200 && typeof json.access_token === 'string') {
    const segundos = Number(json.expires_in);
    return { accessToken: json.access_token, expiraEm: Date.now() + (Number.isFinite(segundos) && segundos > 0 ? segundos : 300) * 1000 };
  }
  if (status >= 500 || status === 429) throw new ErroCielo(`A Cielo está indisponível (HTTP ${status}). Tente de novo em instantes.`, true, status);
  // O manual: 401 com error "missing" = a chamada chegou sem certificado mTLS válido.
  if (status === 401 && json.error === 'missing') {
    throw new ErroCielo('A Cielo não reconheceu o certificado mTLS (resposta "missing"). Confira se o certificado assinado e a chave privada estão cadastrados e são do mesmo ambiente.', false, status, 'certificado');
  }
  if (status === 400 || status === 401 || status === 403) {
    throw new ErroCielo('A Cielo recusou o Client ID ou o Client Secret (ou eles são de outro ambiente).', false, status, 'credenciais');
  }
  throw new ErroCielo(`A Cielo respondeu HTTP ${status} ao pedir o token${detalheDoErro(json) ? `: ${detalheDoErro(json)}` : ''}.`, false, status);
}

// ----------------------------------------------------------------------- links

export interface LinkCielo {
  url: string;
  /** Validade do link, em minutos. */
  duracaoMin: number;
  merchantCode: string;
  fileType: number;
  /** aaaa-mm-dd */
  geradoEm: string;
}

export async function gerarLinks(
  ambiente: AmbienteCielo,
  parametros: ParametrosLinks,
  acesso: { token: string; chaveHmac: string },
  material: MaterialMtls,
  opcoes: OpcoesChamada = {},
): Promise<LinkCielo[]> {
  const corpo = montarCorpoLinks(parametros);
  const { status, corpo: json } = await enviar(
    {
      url: (opcoes.urls ?? URLS_CIELO[ambiente]).links,
      metodo: 'POST',
      cabecalhos: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${acesso.token}`,
        'X-Signature': assinarCorpo(acesso.chaveHmac, corpo),
      },
      corpo,
      certPem: material.certPem,
      keyPem: material.keyPem,
      timeoutMs: opcoes.timeoutMs ?? 30_000,
    },
    opcoes.transporte ?? transporteMtls,
  );
  // A Cielo de produção responde 201 (Created) quando gera os links; o manual e a coleção só falam em 200.
  if (status === 200 || status === 201) {
    const lista = Array.isArray(json.links) ? (json.links as unknown[]) : [];
    return lista.flatMap((item): LinkCielo[] => {
      const l = (item ?? {}) as Record<string, unknown>;
      if (typeof l.url !== 'string' || !l.url) return [];
      return [{ url: l.url, duracaoMin: Number(l.duration) || 0, merchantCode: String(l.merchantCode ?? parametros.merchantCode), fileType: Number(l.fileType), geradoEm: String(l.generationDate ?? '') }];
    });
  }
  if (status >= 500 || status === 429) throw new ErroCielo(`A Cielo está indisponível (HTTP ${status}). Tente de novo em instantes.`, true, status);
  if (status === 401) {
    const detalhe = detalheDoErro(json);
    if (/hmac/i.test(detalhe)) throw new ErroCielo('A Cielo recusou a assinatura (X-Signature / "Invalid HMAC"). Confira a chave HMAC cadastrada.', false, status, 'assinatura');
    throw new ErroCielo('A Cielo recusou o token (expirado ou inválido).', false, status, 'credenciais');
  }
  if (status === 400) throw new ErroCielo(`A Cielo recusou o pedido${detalheDoErro(json) ? `: ${detalheDoErro(json)}` : ''}. Confira o código da matriz de extrato.`, false, status, 'parametros');
  if (status === 422) throw new ErroCielo(`A Cielo recusou os parâmetros${detalheDoErro(json) ? `: ${detalheDoErro(json)}` : ''}. Confira o período e os tipos de arquivo.`, false, status, 'parametros');
  throw new ErroCielo(`A Cielo respondeu HTTP ${status}${detalheDoErro(json) ? `: ${detalheDoErro(json)}` : ''}.`, false, status);
}

// -------------------------------------------------------------------- download

export const LIMITE_ARQUIVO_CIELO_BYTES = 60 * 1024 * 1024;

export interface OpcoesDownload {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Só os testes: aceitar link http (o real é sempre https). */
  permitirHttp?: boolean;
}

/**
 * Baixa o arquivo de um link temporário. O link já carrega a própria autorização: NÃO mandamos token, HMAC nem
 * certificado para ele (são do domínio da API, não do domínio de armazenamento).
 */
export async function baixarArquivo(url: string, opcoes: OpcoesDownload = {}): Promise<Buffer> {
  let alvo: URL;
  try {
    alvo = new URL(url);
  } catch {
    throw new ErroCielo('A Cielo devolveu um link de download inválido.', false, undefined, 'link');
  }
  if (alvo.protocol !== 'https:' && !(opcoes.permitirHttp && alvo.protocol === 'http:')) {
    throw new ErroCielo('A Cielo devolveu um link de download que não é seguro (https).', false, undefined, 'link');
  }
  let resposta: Response;
  try {
    resposta = await (opcoes.fetchImpl ?? fetch)(alvo, { signal: AbortSignal.timeout(opcoes.timeoutMs ?? 60_000) });
  } catch {
    throw new ErroCielo('Não foi possível baixar o arquivo da Cielo (sem conexão ou tempo esgotado).', true, undefined, 'link');
  }
  if (!resposta.ok) {
    // Link vencido costuma voltar 403/410: o chamador pede links novos.
    throw new ErroCielo(`O link do arquivo não funcionou (HTTP ${resposta.status}); ele vale poucos minutos.`, resposta.status >= 500, resposta.status, 'link');
  }
  const declarado = Number(resposta.headers.get('content-length'));
  if (Number.isFinite(declarado) && declarado > LIMITE_ARQUIVO_CIELO_BYTES) throw new ErroCielo('O arquivo da Cielo é grande demais para processar.', false, undefined, 'link');
  const dados = Buffer.from(await resposta.arrayBuffer());
  if (dados.length > LIMITE_ARQUIVO_CIELO_BYTES) throw new ErroCielo('O arquivo da Cielo é grande demais para processar.', false, undefined, 'link');
  return dados;
}
