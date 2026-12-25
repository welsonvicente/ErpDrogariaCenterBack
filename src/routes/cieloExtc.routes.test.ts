import zlib from 'zlib';
import forge from 'node-forge';
import request from 'supertest';
import { AppDataSource } from '../config/data-source';
import { createApp } from '../app';
import { CieloExtcConexao } from '../models/CieloExtcConexao';
import { CieloExtcService } from '../services/CieloExtcService';
import { assinarCorpo, montarCorpoLinks, RequisicaoCielo, TransporteCielo } from '../utils/cielo/extc';
import { desempacotarArquivoCielo } from '../utils/cielo/desempacotar';
import { resetDb } from '../tests/helpers/db';
import { criarAdmin, criarFuncionario, criarOrganizacao, gerarToken } from '../tests/helpers/factory';

/** Tudo aqui é INVENTADO (certificados autoassinados gerados na hora, credenciais e matriz fictícias). Nada vai à Cielo real. */
const MATRIZ = '2891818657';
const CLIENT_ID = 'client-id-de-teste-WXYZ';
const CLIENT_SECRET = 'segredo-de-teste-que-nao-pode-vazar';
const CHAVE_HMAC = 'chave-hmac-de-teste-que-nao-pode-vazar=';
const URLS = { token: 'https://cielo.exemplo/token', links: 'https://cielo.exemplo/links' };

function gerarPar(opcoes: { validoDe?: Date; validoAte?: Date } = {}) {
  const chaves = forge.pki.rsa.generateKeyPair({ bits: 1024, e: 0x10001 });
  const cert = forge.pki.createCertificate();
  cert.publicKey = chaves.publicKey;
  cert.serialNumber = '01' + Math.floor(Math.random() * 1e8).toString(16);
  cert.validity.notBefore = opcoes.validoDe ?? new Date(Date.now() - 2 * 86_400_000);
  cert.validity.notAfter = opcoes.validoAte ?? new Date(Date.now() + 300 * 86_400_000);
  const atributos = [{ name: 'commonName', value: 'drogaria-center-extc-prd-mulesoft-mtls' }, { name: 'countryName', value: 'BR' }];
  cert.setSubject(atributos);
  cert.setIssuer(atributos);
  cert.sign(chaves.privateKey, forge.md.sha256.create());
  return {
    certPem: forge.pki.certificateToPem(cert),
    keyPem: forge.pki.privateKeyToPem(chaves.privateKey),
    certDerBase64: Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), 'binary').toString('base64'),
  };
}

const ARQUIVO_VENDAS = ['0289181865720261207', 'E0000000001', 'E0000000002', '9000000000200'].join('\r\n') + '\r\n';
const ARQUIVO_PIX = ['0289181865720261207', '8000000000001', '9000000000100'].join('\n');

const norm = (pem: string) => pem.split(String.fromCharCode(13)).join("").trim();
/** Cielo de mentira: confere certificado mTLS, credenciais, token e a assinatura HMAC, como a de verdade. */
function criarCieloFalsa(certEsperado: string) {
  const estado = {
    tokensEmitidos: 0,
    pedidos: [] as RequisicaoCielo[],
    falhasLinks: [] as number[],
    semLinks: false,
    tokenAtual: '',
    segredoAceito: CLIENT_SECRET,
    hmacAceita: CHAVE_HMAC,
    baixados: [] as string[],
    linksHttp: false,
    /** Há arquivos reprocessados (processType R)? */
    temReprocessados: false,
    falhaReprocessados: false,
    /** Dia do cadastro da matriz: a Cielo recusa (422) pedido diário de um período que termine antes dele. */
    cadastradaEm: '',
    /** A produção responde 201; o manual mostra 200. Os dois valem. */
    statusLinks: 201,
  };
  const transporte: TransporteCielo = async (req) => {
    estado.pedidos.push(req);
    const json = (status: number, corpo: unknown) => ({ status, corpo: JSON.stringify(corpo) });
    if (norm(req.certPem) !== norm(certEsperado)) return json(401, { error: 'missing' });
    if (req.url === URLS.token) {
      const form = new URLSearchParams(req.corpo);
      if (form.get('grant_type') !== 'client_credentials' || form.get('client_id') !== CLIENT_ID || form.get('client_secret') !== estado.segredoAceito) return json(401, { error: 'unauthorized_client' });
      estado.tokensEmitidos++;
      estado.tokenAtual = `token-${estado.tokensEmitidos}`;
      return json(200, { access_token: estado.tokenAtual, expires_in: 600, token_type: 'Bearer' });
    }
    if (req.url === URLS.links) {
      const falha = estado.falhasLinks.shift();
      if (falha) return json(falha, {});
      if (req.cabecalhos.Authorization !== `Bearer ${estado.tokenAtual}`) return json(401, { status: 401, reason: 'Unauthorized' });
      if (req.cabecalhos['X-Signature'] !== assinarCorpo(estado.hmacAceita, req.corpo)) return json(401, { status: 401, reason: 'Invalid HMAC' });
      const corpo = JSON.parse(req.corpo) as { merchantCode?: string; fileType: number[]; processType: string[]; startDate: string; endDate: string };
      if (corpo.processType.includes('D') && corpo.endDate < estado.cadastradaEm) return json(422, { status: 422, reason: 'Erro de validação - Os dados fornecidos não podem ser processados!' });
      if (corpo.processType.includes('R')) {
        if (estado.falhaReprocessados) return json(422, { status: 422, reason: 'periodo invalido' });
        if (!estado.temReprocessados) return json(estado.statusLinks, { links: [] });
      }
      if (!corpo.merchantCode) return json(400, { errorCode: '400', errorMessage: 'required key [merchantCode] not found' });
      if (corpo.merchantCode !== MATRIZ) return json(422, { status: 422, reason: 'Erro de validação - Os dados fornecidos não podem ser processados!' });
      if (estado.semLinks) return json(estado.statusLinks, { links: [] });
      return json(estado.statusLinks, { links: corpo.fileType.map((t) => ({ url: `${estado.linksHttp ? 'http' : 'https'}://arquivos.exemplo/${t}`, duration: 15, merchantCode: corpo.merchantCode, fileType: t, generationDate: corpo.startDate })) });
    }
    return json(404, {});
  };
  const fetchImpl = (async (entrada: unknown) => {
    const url = String(entrada);
    estado.baixados.push(url);
    const tipo = url.split('/').pop();
    if (tipo === '3') return new Response(Buffer.from(ARQUIVO_VENDAS, 'latin1'));
    if (tipo === '16') return new Response(Buffer.from(ARQUIVO_PIX, 'latin1'));
    return new Response('x', { status: 410 });
  }) as typeof fetch;
  return { estado, transporte, fetchImpl };
}

describe('Cielo (API EXTC) no Conciliador', () => {
  const app = createApp();
  const original = { ...CieloExtcService.opcoes };
  let bom: ReturnType<typeof gerarPar>;
  let outro: ReturnType<typeof gerarPar>;
  let cielo: ReturnType<typeof criarCieloFalsa>;

  beforeAll(() => {
    bom = gerarPar();
    outro = gerarPar();
  }, 60_000);
  afterAll(() => {
    CieloExtcService.opcoes = original;
  });
  beforeEach(async () => {
    await resetDb();
    cielo = criarCieloFalsa(bom.certPem);
    CieloExtcService.opcoes = { chamada: { transporte: cielo.transporte, urls: URLS }, download: { fetchImpl: cielo.fetchImpl }, esperarMs: 1, maxTentativas: 3 };
  });

  const auth = (t: string) => ({ Authorization: `Bearer ${t}` });
  async function contexto(completa = true) {
    const org = await criarOrganizacao();
    const admin = await criarAdmin(org.id);
    const token = gerarToken(admin);
    if (completa) {
      const r = await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ ambiente: 1, merchantCode: MATRIZ, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, hmacChave: CHAVE_HMAC, certificado: bom.certPem, chavePrivada: bom.keyPem });
      expect(r.status).toBe(200);
    }
    return { org, token };
  }
  const resumo = (t: string, query: Record<string, string> = { de: '2026-12-07', ate: '2026-12-07' }) => request(app).get('/api/conciliador/cielo/arquivos/resumo').query(query).set(auth(t));

  describe('assinatura e corpo', () => {
    it('HMAC-SHA256 em base64 (vetor conhecido) usando a chave como texto UTF-8', () => {
      // HMAC_SHA256("key", "The quick brown fox jumps over the lazy dog") = f7bc83f4...3cd8
      expect(assinarCorpo('key', 'The quick brown fox jumps over the lazy dog')).toBe(Buffer.from('f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8', 'hex').toString('base64'));
    });

    it('monta sempre o mesmo corpo (é ele que se assina e se envia)', () => {
      const corpo = montarCorpoLinks({ merchantCode: MATRIZ, fileType: [3, 16], processType: ['D'], startDate: '2026-12-07', endDate: '2026-12-07' });
      expect(corpo).toBe(`{"merchantCode":"${MATRIZ}","fileType":[3,16],"processType":["D"],"startDate":"2026-12-07","endDate":"2026-12-07"}`);
    });
  });

  describe('configuração', () => {
    it('só gerente acessa', async () => {
      const org = await criarOrganizacao();
      const func = await criarFuncionario(org.id);
      expect((await request(app).get('/api/conciliador/cielo').set(auth(gerarToken(func)))).status).toBe(403);
      expect((await request(app).get('/api/conciliador/cielo')).status).toBe(401);
    });

    it('começa sem nada e vai completando conforme a Cielo entrega cada peça', async () => {
      const { token } = await contexto(false);
      const antes = (await request(app).get('/api/conciliador/cielo').set(auth(token))).body;
      expect(antes.configurada).toBe(false);
      expect(antes.faltando).toHaveLength(6);

      const parcial = await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ merchantCode: MATRIZ, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, hmacChave: CHAVE_HMAC });
      expect(parcial.body.configurada).toBe(false);
      expect(parcial.body.faltando).toEqual(['Certificado assinado (.cer)', 'Chave privada (.key)']);
      expect(parcial.body.merchantCodeFinal).toBe('8657');
      expect(parcial.body.clientIdFinal).toBe('WXYZ');

      await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ chavePrivada: bom.keyPem });
      const final = await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ certificado: bom.certPem });
      expect(final.body.configurada).toBe(true);
      expect(final.body.faltando).toEqual([]);
      expect(final.body.certificado).toMatchObject({ cadastrado: true, situacao: 'valido', assunto: 'drogaria-center-extc-prd-mulesoft-mtls' });
    });

    it('guarda tudo cifrado e nunca devolve segredo, chave nem certificado', async () => {
      const { org, token } = await contexto();
      const corpoGet = JSON.stringify((await request(app).get('/api/conciliador/cielo').set(auth(token))).body);
      for (const segredo of [CLIENT_SECRET, CHAVE_HMAC, CLIENT_ID, bom.keyPem.slice(40, 120), MATRIZ]) expect(corpoGet).not.toContain(segredo);

      const linha = await AppDataSource.getRepository(CieloExtcConexao).findOneByOrFail({ organizacaoId: org.id });
      const guardado = JSON.stringify({ ...linha, merchantCode: undefined });
      for (const segredo of [CLIENT_SECRET, CHAVE_HMAC, CLIENT_ID, 'BEGIN']) expect(guardado).not.toContain(segredo);
      expect(linha.merchantCode).toBe(MATRIZ);
    });

    it('aceita o .cer em binário (base64) e converte para PEM', async () => {
      const { token } = await contexto(false);
      await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ chavePrivada: bom.keyPem });
      const r = await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ certificado: bom.certDerBase64 });
      expect(r.status).toBe(200);
      expect(r.body.certificado.cadastrado).toBe(true);
    });

    it('recusa chave que não combina com o certificado (nos dois sentidos)', async () => {
      const { token } = await contexto(false);
      const a = await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ certificado: bom.certPem, chavePrivada: outro.keyPem });
      expect(a.status).toBe(422);
      expect(a.body.message ?? a.body.error).toMatch(/não combina/i);

      await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ certificado: bom.certPem });
      const b = await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ chavePrivada: outro.keyPem });
      expect(b.status).toBe(422);
    });

    it('recusa certificado vencido, lixo, matriz inválida e pedido vazio', async () => {
      const { token } = await contexto(false);
      const vencido = gerarPar({ validoDe: new Date(Date.now() - 400 * 86_400_000), validoAte: new Date(Date.now() - 86_400_000) });
      expect((await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ certificado: vencido.certPem })).status).toBe(422);
      expect((await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ certificado: 'isto não é um certificado' })).status).toBe(422);
      expect((await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ chavePrivada: 'isto não é uma chave' })).status).toBe(422);
      expect((await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ merchantCode: 'abc' })).status).toBe(422);
      expect((await request(app).put('/api/conciliador/cielo').set(auth(token)).send({})).status).toBe(422);
    });

    it('remove a conexão', async () => {
      const { token } = await contexto();
      expect((await request(app).delete('/api/conciliador/cielo').set(auth(token))).status).toBe(204);
      expect((await request(app).get('/api/conciliador/cielo').set(auth(token))).body.configurada).toBe(false);
    });
  });

  describe('testar conexão', () => {
    it('sem configuração completa, explica o que falta (sem chamar a Cielo)', async () => {
      const { token } = await contexto(false);
      const r = await request(app).post('/api/conciliador/cielo/testar').set(auth(token)).send({});
      expect(r.body.ok).toBe(false);
      expect(r.body.mensagem).toMatch(/Falta configurar/);
      expect(cielo.estado.pedidos).toHaveLength(0);
    });

    it('funciona de ponta a ponta: certificado → token → links assinados', async () => {
      const { token } = await contexto();
      const r = await request(app).post('/api/conciliador/cielo/testar').set(auth(token)).send({});
      expect(r.body.ok).toBe(true);
      expect(r.body.etapas).toHaveLength(2);
      expect(r.body.etapas.every((e: { ok: boolean }) => e.ok)).toBe(true);
      // todas as chamadas levaram o certificado mTLS e a chave privada
      expect(cielo.estado.pedidos.every((p) => norm(p.certPem) === norm(bom.certPem) && p.keyPem.includes('PRIVATE KEY'))).toBe(true);
      // o corpo assinado é o mesmo que foi enviado, e o token vai como Bearer
      const links = cielo.estado.pedidos.find((p) => p.url === URLS.links)!;
      expect(links.cabecalhos['X-Signature']).toBe(assinarCorpo(CHAVE_HMAC, links.corpo));
      expect(links.cabecalhos.Authorization).toBe('Bearer token-1');
      expect(JSON.stringify(r.body)).not.toContain(CLIENT_SECRET);
    });

    it('diz que não há arquivo ontem quando a Cielo devolve lista vazia, e ainda assim valida a assinatura', async () => {
      const { token } = await contexto();
      cielo.estado.semLinks = true;
      const r = await request(app).post('/api/conciliador/cielo/testar').set(auth(token)).send({});
      expect(r.body.ok).toBe(true);
      expect(r.body.etapas[1].mensagem).toMatch(/não tem arquivo/i);
    });

    it('aponta o certificado quando a Cielo responde "missing"', async () => {
      const { token } = await contexto();
      cielo.estado.pedidos.length = 0;
      await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ certificado: outro.certPem, chavePrivada: outro.keyPem });
      const r = await request(app).post('/api/conciliador/cielo/testar').set(auth(token)).send({});
      expect(r.body.ok).toBe(false);
      expect(r.body.etapas[0].ok).toBe(false);
      expect(r.body.mensagem).toMatch(/certificado mTLS/i);
    });

    it('aponta as credenciais quando o Secret está errado', async () => {
      const { token } = await contexto();
      cielo.estado.segredoAceito = 'outro-segredo';
      const r = await request(app).post('/api/conciliador/cielo/testar').set(auth(token)).send({});
      expect(r.body.ok).toBe(false);
      expect(r.body.mensagem).toMatch(/Client ID ou o Client Secret/);
      expect(JSON.stringify(r.body)).not.toContain(CLIENT_SECRET);
    });

    it('aponta a chave HMAC quando a assinatura não confere (etapa 1 passou)', async () => {
      const { token } = await contexto();
      cielo.estado.hmacAceita = 'outra-chave';
      const r = await request(app).post('/api/conciliador/cielo/testar').set(auth(token)).send({});
      expect(r.body.ok).toBe(false);
      expect(r.body.etapas[0].ok).toBe(true);
      expect(r.body.etapas[1].ok).toBe(false);
      expect(r.body.mensagem).toMatch(/chave HMAC/i);
      expect(JSON.stringify(r.body)).not.toContain(CHAVE_HMAC);
    });
  });

  describe('vendas para o conciliador', () => {
    const vendas = (t: string, query: Record<string, string>) => request(app).get('/api/conciliador/cielo/vendas').query(query).set(auth(t));

    it('pede cartão e Pix com 2 dias de folga e devolve o texto dos arquivos', async () => {
      const { token } = await contexto();
      const r = await vendas(token, { de: '2026-09-07', ate: '2026-09-08' });
      expect(r.status).toBe(200);
      const corpo = JSON.parse(cielo.estado.pedidos.find((p) => p.url === URLS.links)!.corpo);
      expect(corpo).toMatchObject({ fileType: [3, 16], processType: ['D'], startDate: '2026-09-07', endDate: '2026-09-10' });
      expect(r.body.arquivos.map((a: { tipo: number; texto: string }) => [a.tipo, a.texto])).toEqual([
        [3, ARQUIVO_VENDAS],
        [16, ARQUIVO_PIX],
      ]);
    });

    it('pede também os reprocessados, de `de` até hoje, e eles vêm antes dos diários', async () => {
      const { token } = await contexto();
      const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
      const dias = (n: number) => new Date(Date.parse(`${hoje}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
      cielo.estado.temReprocessados = true;
      const r = await vendas(token, { de: dias(40), ate: dias(39) });
      expect(r.status).toBe(200);
      const pedidos = cielo.estado.pedidos.filter((p) => p.url === URLS.links).map((p) => JSON.parse(p.corpo));
      expect(pedidos.map((p) => [p.processType[0], p.startDate, p.endDate])).toEqual([
        ['D', dias(40), dias(37)],
        ['R', dias(30), hoje],
        ['R', dias(61), dias(31)],
        ['R', dias(70), dias(62)],
      ]);
      expect(r.body.arquivos.map((a: { geradoEm: string }) => a.geradoEm)).toEqual([dias(30), dias(30), dias(61), dias(61), dias(70), dias(70), dias(40), dias(40)]);
    });

    it('falha só nos reprocessados não derruba a busca quando há arquivos diários', async () => {
      const { token } = await contexto();
      cielo.estado.falhaReprocessados = true;
      const r = await vendas(token, { de: '2026-09-07', ate: '2026-09-07' });
      expect(r.status).toBe(200);
      expect(r.body.arquivos).toHaveLength(2);
      cielo.estado.semLinks = true;
      expect((await vendas(token, { de: '2026-09-07', ate: '2026-09-07' })).status).toBe(424);
    });

    it('dias anteriores ao cadastro da matriz vêm dos reprocessados; sem eles, mostra a recusa da Cielo', async () => {
      const { token } = await contexto();
      const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
      const dias = (n: number) => new Date(Date.parse(`${hoje}T12:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
      cielo.estado.cadastradaEm = hoje;
      cielo.estado.temReprocessados = true;
      const r = await vendas(token, { de: dias(20), ate: dias(19) });
      expect(r.status).toBe(200);
      expect(r.body.arquivos).toHaveLength(4); // duas janelas de reprocessados (2 tipos cada); a tela tira as repetidas
      cielo.estado.temReprocessados = false;
      const semNada = await vendas(token, { de: dias(20), ate: dias(19) });
      expect(semNada.status).toBe(424);
      expect(semNada.body.message).toContain('Erro de validação');
    });

    it('o teste de conexão pede de ontem até hoje, e passa no dia seguinte ao cadastro', async () => {
      const { token } = await contexto();
      cielo.estado.cadastradaEm = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
      const r = await request(app).post('/api/conciliador/cielo/testar').set(auth(token)).send({});
      expect(r.body.ok).toBe(true);
    });

    it('não pede além de hoje e recusa período inválido', async () => {
      const { token } = await contexto();
      const hoje = new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
      expect((await vendas(token, { de: hoje, ate: hoje })).status).toBe(200);
      expect(JSON.parse(cielo.estado.pedidos.find((p) => p.url === URLS.links)!.corpo).endDate).toBe(hoje);
      expect((await vendas(token, { de: '2026-09-08', ate: '2026-09-07' })).status).toBe(422);
      expect((await vendas(token, { de: '2026-09-01', ate: '2026-09-30' })).status).toBe(422);
    });

    it('sem a conexão cadastrada não chama a Cielo', async () => {
      const { token } = await contexto(false);
      const r = await vendas(token, { de: '2026-09-07', ate: '2026-09-07' });
      expect(r.status).toBeGreaterThanOrEqual(400);
      expect(r.status).not.toBe(401);
      expect(cielo.estado.pedidos).toHaveLength(0);
    });

    it('abre arquivo em texto, GZIP e ZIP (com e sem compressão)', () => {
      const texto = Buffer.from(ARQUIVO_VENDAS, 'latin1');
      const zip = (metodo: 0 | 8) => {
        const nome = Buffer.from('CIELO03.TXT');
        const dados = metodo === 8 ? zlib.deflateRawSync(texto) : texto;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(metodo, 8);
        local.writeUInt32LE(dados.length, 18);
        local.writeUInt16LE(nome.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(metodo, 10);
        central.writeUInt32LE(dados.length, 20);
        central.writeUInt16LE(nome.length, 28);
        const fim = Buffer.alloc(22);
        fim.writeUInt32LE(0x06054b50, 0);
        fim.writeUInt16LE(1, 10);
        fim.writeUInt32LE(local.length + nome.length + dados.length, 16);
        return Buffer.concat([local, nome, dados, central, nome, fim]);
      };
      expect(desempacotarArquivoCielo(texto)).toEqual([{ nome: '', conteudo: texto }]);
      expect(desempacotarArquivoCielo(zlib.gzipSync(texto))[0].conteudo.toString('latin1')).toBe(ARQUIVO_VENDAS);
      for (const metodo of [0, 8] as const) {
        const [parte] = desempacotarArquivoCielo(zip(metodo));
        expect(parte.nome).toBe('CIELO03.TXT');
        expect(parte.conteudo.toString('latin1')).toBe(ARQUIVO_VENDAS);
      }
      expect(() => desempacotarArquivoCielo(Buffer.concat([Buffer.from([0x1f, 0x8b, 0x08]), Buffer.from('lixo')]))).toThrow(/compactado/);
    });
  });

  describe('arquivos', () => {
    it('baixa na hora e devolve só um resumo (tipo, tamanho e registros por tipo), sem o conteúdo', async () => {
      const { token } = await contexto();
      const r = await resumo(token, { de: '2026-12-07', ate: '2026-12-07', tipos: '3,16' });
      expect(r.status).toBe(200);
      expect(r.body.arquivos).toEqual([
        { tipo: 3, nomeDoTipo: 'Vendas (Captura e Previsão)', geradoEm: '2026-12-07', tamanhoBytes: Buffer.byteLength(ARQUIVO_VENDAS, 'latin1'), registros: { '0': 1, E: 2, '9': 1 } },
        { tipo: 16, nomeDoTipo: 'PIX', geradoEm: '2026-12-07', tamanhoBytes: Buffer.byteLength(ARQUIVO_PIX, 'latin1'), registros: { '0': 1, '8': 1, '9': 1 } },
      ]);
      expect(JSON.stringify(r.body)).not.toContain('E0000000001');
      expect(cielo.estado.baixados).toEqual(['https://arquivos.exemplo/3', 'https://arquivos.exemplo/16']);
      // o download do link NÃO leva token nem HMAC (o link já traz a própria autorização)
      expect(cielo.estado.pedidos.filter((p) => p.url !== URLS.token && p.url !== URLS.links)).toHaveLength(0);
    });

    it('usa vendas, pagamentos e PIX por padrão e reaproveita o token entre as buscas', async () => {
      const { token } = await contexto();
      await resumo(token);
      await resumo(token);
      expect(cielo.estado.tokensEmitidos).toBe(1);
      const corpo = JSON.parse(cielo.estado.pedidos.find((p) => p.url === URLS.links)!.corpo);
      expect(corpo).toMatchObject({ merchantCode: MATRIZ, fileType: [3, 4, 16], processType: ['D'], startDate: '2026-12-07', endDate: '2026-12-07' });
    });

    it('pede token novo se o Secret mudou', async () => {
      const { token } = await contexto();
      await resumo(token, { de: '2026-12-07', ate: '2026-12-07', tipos: '3' });
      await request(app).put('/api/conciliador/cielo').set(auth(token)).send({ clientSecret: 'novo-segredo' });
      cielo.estado.segredoAceito = 'novo-segredo';
      const r = await resumo(token, { de: '2026-12-07', ate: '2026-12-07', tipos: '3' });
      expect(r.status).toBe(200);
      expect(cielo.estado.tokensEmitidos).toBe(2);
    });

    it('tenta de novo quando a Cielo falha de passagem (5xx) e vira 424 se não melhora', async () => {
      const { token } = await contexto();
      cielo.estado.falhasLinks = [503];
      expect((await resumo(token, { de: '2026-12-07', ate: '2026-12-07', tipos: '3' })).status).toBe(200);

      cielo.estado.falhasLinks = [503, 503, 503];
      const r = await resumo(token, { de: '2026-12-07', ate: '2026-12-07', tipos: '3' });
      expect(r.status).toBe(424);
    });

    it('falha da Cielo é 424 (nunca 401, que a tela entende como sessão expirada, nem 502, que o Cloudflare engole) e não vaza segredos', async () => {
      const { token } = await contexto();
      cielo.estado.hmacAceita = 'outra-chave';
      const r = await resumo(token);
      expect(r.status).toBe(424);
      expect(JSON.stringify(r.body)).not.toContain(CHAVE_HMAC);
    });

    it('recusa link de download que não é https e link vencido', async () => {
      const { token } = await contexto();
      cielo.estado.linksHttp = true;
      expect((await resumo(token, { de: '2026-12-07', ate: '2026-12-07', tipos: '3' })).status).toBe(424);
      cielo.estado.linksHttp = false;
      const vencido = await resumo(token, { de: '2026-12-07', ate: '2026-12-07', tipos: '4' }); // o servidor de arquivos responde 410 para o tipo 4
      expect(vencido.status).toBe(424);
      expect(vencido.body.message ?? vencido.body.error).toMatch(/link do arquivo/i);
    });

    it('valida período e tipos antes de chamar a Cielo', async () => {
      const { token } = await contexto();
      cielo.estado.pedidos.length = 0;
      expect((await resumo(token, { de: '2026-12-08', ate: '2026-12-07' })).status).toBe(422);
      expect((await resumo(token, { de: '2026-11-01', ate: '2026-12-31' })).status).toBe(422);
      expect((await resumo(token, { de: '2026-12-07', ate: '2026-12-07', tipos: '7' })).status).toBe(422);
      expect((await resumo(token, { de: '2026-12-07', ate: '2026-12-07', tipos: 'x' })).status).toBe(422);
      expect((await resumo(token, { de: 'ontem', ate: '2026-12-07' })).status).toBe(422);
      expect(cielo.estado.pedidos).toHaveLength(0);
    });

    it('pede a configuração antes de baixar', async () => {
      const { token } = await contexto(false);
      const r = await resumo(token);
      expect(r.status).toBe(422);
      expect(r.body.message ?? r.body.error).toMatch(/Falta configurar/);
    });
  });
});
