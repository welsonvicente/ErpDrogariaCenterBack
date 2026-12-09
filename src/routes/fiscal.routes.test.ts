import request from 'supertest';
import { createApp } from '../app';
import { AppDataSource } from '../config/data-source';
import { FiscalConfiguracao, FiscalEmail, FiscalEvento, FiscalNota } from '../models/Fiscal';
import { PerfilUsuario } from '../models/Usuario';
import { rodarCicloFiscal } from '../jobs/fiscalJob';
import { FiscalConfigService } from '../services/FiscalConfigService';
import { FiscalDistribuicaoService, MAX_CHAMADAS_POR_EXECUCAO } from '../services/FiscalDistribuicaoService';
import { FiscalEmailService, MAX_TENTATIVAS_EMAIL } from '../services/FiscalEmailService';
import { FiscalNotaService } from '../services/FiscalNotaService';
import { resetDb } from '../tests/helpers/db';
import { criarAdmin, criarFuncionario, criarOrganizacao, gerarToken } from '../tests/helpers/factory';
import { chaveNfe, CNPJ_FORNECEDOR, docProcEvento, docProcNFe, docResEvento, docResNFe, enviadorFalso, gerarPfx, respostaSoap, sefazFalsa } from '../tests/helpers/fiscal';
import { ErroSefaz } from '../utils/fiscal/sefaz';

const MIN = 60_000;
const T0 = new Date('2026-12-07T13:00:00Z');
const depois = (minutos: number) => new Date(T0.getTime() + minutos * MIN);

describe('/api/fiscal (Monitor Fiscal)', () => {
  const app = createApp();
  let pfxBom: ReturnType<typeof gerarPfx>;

  beforeAll(() => {
    pfxBom = gerarPfx();
  });
  beforeEach(async () => {
    await resetDb();
    FiscalDistribuicaoService.transporte = undefined;
    FiscalEmailService.enviador = undefined;
  });
  afterAll(() => {
    FiscalDistribuicaoService.transporte = undefined;
    FiscalEmailService.enviador = undefined;
  });

  const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
  async function contexto() {
    const org = await criarOrganizacao();
    const admin = await criarAdmin(org.id);
    const gerente = await criarAdmin(org.id, { perfil: PerfilUsuario.GERENTE });
    return { org, admin, gerente, tokenAdmin: gerarToken(admin), tokenGerente: gerarToken(gerente) };
  }
  const enviarCert = (token: string, corpo: Record<string, unknown> = {}) => request(app).put('/api/fiscal/certificado').set(auth(token)).send({ arquivoBase64: pfxBom.base64, senha: pfxBom.senha, ...corpo });
  const config = (orgId: string) => AppDataSource.getRepository(FiscalConfiguracao).findOneOrFail({ where: { organizacaoId: orgId } });

  /** Org pronta para consultar: certificado enviado e consulta ligada (em homologação). */
  async function pronto(configExtra: Record<string, unknown> = {}) {
    const ctx = await contexto();
    expect((await enviarCert(ctx.tokenAdmin)).status).toBe(200);
    const atual = (await request(app).get('/api/fiscal/configuracao').set(auth(ctx.tokenAdmin))).body;
    const res = await request(app)
      .put('/api/fiscal/configuracao')
      .set(auth(ctx.tokenAdmin))
      .send({ ...atual, consultaAtiva: true, emailsDestino: ['compras@drogariacenter.com.br'], ...configExtra });
    expect(res.status).toBe(200);
    // Esta suíte testa a fila individual (um e-mail por nota, na hora); o envio em lote tem a suíte própria
    // (fiscalEnvioXml.routes.test.ts). O padrão de produção é LOTE.
    await AppDataSource.getRepository(FiscalConfiguracao).update({ organizacaoId: ctx.org.id }, { modoEnvioXml: 'IMEDIATO' });
    return ctx;
  }
  const usarSefaz = (respostas: Parameters<typeof sefazFalsa>[0]) => {
    const sefaz = sefazFalsa(respostas);
    FiscalDistribuicaoService.transporte = sefaz.transporte;
    return sefaz;
  };

  // ------------------------------------------------------------------ permissões

  describe('permissões', () => {
    it('funcionário não acessa nada do módulo; sem login é 401', async () => {
      const org = await criarOrganizacao();
      const func = await criarFuncionario(org.id);
      const token = gerarToken(func);
      for (const rota of ['/painel', '/notas', '/configuracao', '/certificado', '/diagnostico', '/fornecedores', '/emails', '/consultas']) {
        expect((await request(app).get(`/api/fiscal${rota}`).set(auth(token))).status).toBe(403);
      }
      expect((await request(app).get('/api/fiscal/painel')).status).toBe(401);
    });

    it('gerente lê tudo e consulta, mas só ADMIN altera configuração e certificado', async () => {
      const { tokenGerente } = await contexto();
      expect((await request(app).get('/api/fiscal/painel').set(auth(tokenGerente))).status).toBe(200);
      expect((await request(app).get('/api/fiscal/configuracao').set(auth(tokenGerente))).status).toBe(200);
      expect((await enviarCert(tokenGerente)).status).toBe(403);
      expect((await request(app).delete('/api/fiscal/certificado').set(auth(tokenGerente))).status).toBe(403);
      expect((await request(app).put('/api/fiscal/configuracao').set(auth(tokenGerente)).send({})).status).toBe(403);
    });

    it('uma organização nunca vê as notas de outra', async () => {
      const a = await pronto();
      usarSefaz([respostaSoap(138, 'Documento localizado', 1, 1, [docProcNFe(1, chaveNfe(10))])]);
      await FiscalDistribuicaoService.executar(a.org.id, 'MANUAL', T0);
      const b = await contexto();
      expect((await request(app).get('/api/fiscal/notas').set(auth(b.tokenAdmin))).body.total).toBe(0);
      const nota = await AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: { organizacaoId: a.org.id } });
      expect((await request(app).get(`/api/fiscal/notas/${nota.id}`).set(auth(b.tokenAdmin))).status).toBe(404);
      expect((await request(app).get(`/api/fiscal/notas/${nota.id}/xml`).set(auth(b.tokenAdmin))).status).toBe(404);
    });
  });

  // ------------------------------------------------------------------ certificado

  describe('certificado digital', () => {
    it('guarda o A1 cifrado e nunca devolve arquivo nem senha', async () => {
      const { org, tokenAdmin } = await contexto();
      const res = await enviarCert(tokenAdmin);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ existe: true, situacao: 'VALIDO', cnpj: '45595257000171' });
      expect(res.body.titular).toContain('DROGARIA TESTE LTDA');
      const texto = JSON.stringify(res.body) + JSON.stringify((await request(app).get('/api/fiscal/certificado').set(auth(tokenAdmin))).body);
      expect(texto).not.toContain(pfxBom.base64.slice(0, 40));
      expect(texto).not.toContain(pfxBom.senha);

      const [linha] = await AppDataSource.query('SELECT pfx_cifrado, senha_cifrada FROM fiscal_certificados WHERE organizacao_id = $1', [org.id]);
      expect(linha.pfx_cifrado).toMatch(/^v1\./);
      expect(linha.senha_cifrada).toMatch(/^v1\./);
      expect(linha.pfx_cifrado).not.toContain(pfxBom.base64.slice(0, 40));
      expect(linha.senha_cifrada).not.toContain(pfxBom.senha);
      // a chave de cifra de fato abre o que foi guardado
      const material = await FiscalConfigService.carregarMaterial(org.id);
      expect(material.certPem).toContain('BEGIN CERTIFICATE');
      expect(material.keyPem).toContain('PRIVATE KEY');
    });

    it('recusa senha errada, arquivo que não é certificado, vencido e de outro CNPJ', async () => {
      const { tokenAdmin } = await contexto();
      const errada = await enviarCert(tokenAdmin, { senha: 'outra-senha' });
      expect(errada.status).toBe(422);
      expect(errada.body.message).toMatch(/senha/i);

      const lixo = await enviarCert(tokenAdmin, { arquivoBase64: Buffer.from('isto nao e um certificado '.repeat(10)).toString('base64') });
      expect(lixo.status).toBe(422);
      expect(lixo.body.message).toMatch(/\.pfx|\.p12/);

      const vencido = gerarPfx({ validoDe: new Date('2024-01-01'), validoAte: new Date('2025-01-01') });
      const resVencido = await enviarCert(tokenAdmin, { arquivoBase64: vencido.base64, senha: vencido.senha });
      expect(resVencido.status).toBe(422);
      expect(resVencido.body.message).toMatch(/venceu/);

      const outro = gerarPfx({ cnpj: '99888777000166' });
      const resOutro = await enviarCert(tokenAdmin, { arquivoBase64: outro.base64, senha: outro.senha });
      expect(resOutro.status).toBe(422);
      expect(resOutro.body.message).toMatch(/outro CNPJ/);

      expect((await request(app).get('/api/fiscal/certificado').set(auth(tokenAdmin))).body.existe).toBe(false);
    });

    it('avisa quando está perto de vencer e trocar de certificado mantém só um ativo', async () => {
      const { org, tokenAdmin } = await contexto();
      const quase = gerarPfx({ validoAte: new Date(Date.now() + 10 * 86_400_000) });
      const res = await enviarCert(tokenAdmin, { arquivoBase64: quase.base64, senha: quase.senha });
      expect(res.body.situacao).toBe('VENCE_EM_BREVE');
      const painel = (await request(app).get('/api/fiscal/painel').set(auth(tokenAdmin))).body;
      expect(painel.alertas.some((a: { texto: string }) => /vence em/.test(a.texto))).toBe(true);

      await enviarCert(tokenAdmin);
      const [{ ativos, total }] = await AppDataSource.query(`SELECT COUNT(*) FILTER (WHERE ativo)::int AS ativos, COUNT(*)::int AS total FROM fiscal_certificados WHERE organizacao_id = $1`, [org.id]);
      expect({ ativos, total }).toEqual({ ativos: 1, total: 2 });
    });

    it('remover o certificado desliga a consulta e a consulta com certificado vencido é recusada', async () => {
      const { org, tokenAdmin } = await pronto();
      expect((await config(org.id)).consultaAtiva).toBe(true);
      await AppDataSource.query(`UPDATE fiscal_certificados SET valido_ate = now() - interval '1 day' WHERE organizacao_id = $1`, [org.id]);
      usarSefaz([]);
      await expect(FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0)).rejects.toThrow(/vencido/);
      expect((await request(app).get('/api/fiscal/painel').set(auth(tokenAdmin))).body.consulta).toBe('vermelho');

      expect((await request(app).delete('/api/fiscal/certificado').set(auth(tokenAdmin))).status).toBe(204);
      expect((await config(org.id)).consultaAtiva).toBe(false);
    });
  });

  // ------------------------------------------------------------------ configuração

  describe('configuração', () => {
    it('nasce desligada, em homologação, no CNPJ da empresa — e sem certificado não liga nem vai para produção', async () => {
      const { tokenAdmin } = await contexto();
      const inicial = (await request(app).get('/api/fiscal/configuracao').set(auth(tokenAdmin))).body;
      expect(inicial).toMatchObject({ cnpj: '45595257000171', ambiente: 2, consultaAtiva: false, intervaloMinutos: 60, ultNsu: '000000000000000', cienciaAutomatica: false, smtpConfigurado: false });

      const corpo = { ...inicial, emailsDestino: [] };
      const ligar = await request(app).put('/api/fiscal/configuracao').set(auth(tokenAdmin)).send({ ...corpo, consultaAtiva: true });
      expect(ligar.status).toBe(409);
      const producao = await request(app).put('/api/fiscal/configuracao').set(auth(tokenAdmin)).send({ ...corpo, ambiente: 1 });
      expect(producao.status).toBe(409);
    });

    it('valida CNPJ, intervalo mínimo de 60 min e e-mails', async () => {
      const { tokenAdmin } = await contexto();
      const base = (await request(app).get('/api/fiscal/configuracao').set(auth(tokenAdmin))).body;
      const put = (extra: Record<string, unknown>) => request(app).put('/api/fiscal/configuracao').set(auth(tokenAdmin)).send({ ...base, ...extra });
      expect((await put({ cnpj: '11111111111111' })).status).toBe(422);
      expect((await put({ intervaloMinutos: 30 })).status).toBe(422);
      expect((await put({ emailsDestino: ['isto-nao-e-email'] })).status).toBe(422);
      const ok = await put({ emailsDestino: ['A@Empresa.com.br'], intervaloMinutos: 90 });
      expect(ok.status).toBe(200);
      expect(ok.body.emailsDestino).toEqual(['a@empresa.com.br']);
    });

    it('depois da primeira consulta não deixa trocar CNPJ/ambiente (o NSU não pode ser reiniciado por engano)', async () => {
      const { org, tokenAdmin } = await pronto();
      usarSefaz([respostaSoap(137, 'Nenhum documento localizado', 5, 5)]);
      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      const atual = (await request(app).get('/api/fiscal/configuracao').set(auth(tokenAdmin))).body;
      const res = await request(app).put('/api/fiscal/configuracao').set(auth(tokenAdmin)).send({ ...atual, ambiente: 1 });
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/NSU/);
    });
  });

  // ------------------------------------------------------------------ consulta à SEFAZ

  describe('consulta à SEFAZ (distNSU)', () => {
    it('cStat 138: grava resumo, nota completa, cancelamento; avança o NSU e agenda a próxima em 60 min', async () => {
      const { org } = await pronto();
      const c1 = chaveNfe(1);
      const c2 = chaveNfe(2);
      const c3 = chaveNfe(3);
      const sefaz = usarSefaz([
        respostaSoap(138, 'Documento(s) localizado(s)', 4, 4, [docResNFe(1, c1), docProcNFe(2, c2), docResNFe(3, c3), docProcEvento(4, c3)]),
      ]);
      const r = await FiscalDistribuicaoService.executar(org.id, 'AGENDADA', T0);

      expect(r).toMatchObject({ sucesso: true, cstat: 138, chamadas: 1, documentos: 4, notasNovas: 3, eventos: 1, cancelamentos: 1, ultNsu: '000000000000004' });
      expect(sefaz.ultNsuPedido(0)).toBe('000000000000000');
      expect(sefaz.pedidos[0].url).toContain('hom1.nfe.fazenda.gov.br'); // homologação, nunca produção por padrão
      expect(sefaz.pedidos[0].corpo).toContain('<CNPJ>45595257000171</CNPJ>');
      expect(sefaz.pedidos[0].corpo).toContain('<cUFAutor>26</cUFAutor>');
      expect(r.proximaConsultaEm!.getTime()).toBe(depois(60).getTime());

      const notas = await AppDataSource.getRepository(FiscalNota).find({ where: { organizacaoId: org.id }, order: { chave: 'ASC' } });
      expect(notas.map((n) => [n.tipoDocumento, n.situacao])).toEqual([
        ['RESUMO', 'AUTORIZADA'],
        ['COMPLETA', 'AUTORIZADA'],
        ['RESUMO', 'CANCELADA'],
      ]);
      expect(notas[0]).toMatchObject({ emitenteNome: 'DISTRIBUIDORA FICTICIA LTDA', emitenteCnpj: CNPJ_FORNECEDOR, valorTotal: 1234.56, numero: '1', serie: '1', xml: null });
      expect(notas[1]).toMatchObject({ numero: '2', valorTotal: 1234.56 });
      expect(notas[1].itens).toHaveLength(2);
      expect(notas[1].xml).toContain('<nfeProc');
      expect(notas[2].canceladaEm).not.toBeNull();
      expect((await config(org.id)).ultNsu).toBe('000000000000004');
    });

    it('reprocessar o mesmo NSU não duplica notas, eventos nem e-mails', async () => {
      const { org } = await pronto();
      const chave = chaveNfe(7);
      const lote = respostaSoap(138, 'ok', 2, 2, [docProcNFe(1, chave), docResEvento(2, chave, '210210')]);
      usarSefaz([lote, lote]);
      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      // simula uma falha depois de gravar: o NSU volta e o mesmo lote é entregue de novo
      await AppDataSource.getRepository(FiscalConfiguracao).update({ organizacaoId: org.id }, { ultNsu: '000000000000000', proximaConsultaEm: null });
      const r2 = await FiscalDistribuicaoService.executar(org.id, 'MANUAL', depois(5));
      expect(r2).toMatchObject({ documentos: 2, notasNovas: 0, eventos: 0 });
      expect(await AppDataSource.getRepository(FiscalNota).count()).toBe(1);
      expect(await AppDataSource.getRepository(FiscalEvento).count()).toBe(1);
      expect(await AppDataSource.getRepository(FiscalEmail).count()).toBe(1);
      expect((await AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: { chave } })).manifestacao).toBe('CIENCIA');
    });

    it('cStat 137: não grava nada, espera ao menos 1 h e recusa consultar antes disso', async () => {
      const { org } = await pronto();
      const sefaz = usarSefaz([respostaSoap(137, 'Nenhum documento localizado', 0, 0), respostaSoap(137, 'Nenhum documento localizado', 0, 0)]);
      const r = await FiscalDistribuicaoService.executar(org.id, 'AGENDADA', T0);
      expect(r).toMatchObject({ cstat: 137, documentos: 0, sucesso: true });
      expect(r.proximaConsultaEm!.getTime()).toBe(depois(60).getTime());

      await expect(FiscalDistribuicaoService.executar(org.id, 'MANUAL', depois(59))).rejects.toMatchObject({ statusCode: 409 });
      expect(sefaz.pedidos).toHaveLength(1); // a SEFAZ nem foi incomodada
      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', depois(60));
      expect(sefaz.pedidos).toHaveLength(2);
    });

    it('o intervalo configurado maior que 60 min também vale depois do 137', async () => {
      const { org } = await pronto({ intervaloMinutos: 120 });
      usarSefaz([respostaSoap(137, 'Nenhum documento localizado', 0, 0)]);
      const r = await FiscalDistribuicaoService.executar(org.id, 'AGENDADA', T0);
      expect(r.proximaConsultaEm!.getTime()).toBe(depois(120).getTime());
    });

    it('cStat 656: para na hora, guarda o ultNSU devolvido e respeita o bloqueio', async () => {
      const { org } = await pronto();
      const sefaz = usarSefaz([respostaSoap(656, 'Rejeicao: Consumo Indevido', 42, 99), respostaSoap(137, 'Nenhum documento localizado', 42, 99)]);
      const r = await FiscalDistribuicaoService.executar(org.id, 'AGENDADA', T0);
      expect(r).toMatchObject({ sucesso: false, cstat: 656, chamadas: 1, ultNsu: '000000000000042' });
      expect(r.erro).toMatch(/656/);
      expect(sefaz.pedidos).toHaveLength(1); // não insistiu

      const cfg = await config(org.id);
      expect(cfg.bloqueadoAte!.getTime()).toBeGreaterThanOrEqual(depois(60).getTime());
      await expect(FiscalDistribuicaoService.executar(org.id, 'MANUAL', depois(30))).rejects.toThrow(/bloqueou/);
      expect(await FiscalNotaService.painel(org.id, depois(30))).toMatchObject({ consulta: 'vermelho' });
      expect(sefaz.pedidos).toHaveLength(1);

      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', depois(62));
      expect(sefaz.ultNsuPedido(1)).toBe('000000000000042'); // continuou de onde a SEFAZ mandou, sem reiniciar
    });

    it('enquanto ultNSU < maxNSU segue chamando; para ao alcançar o maxNSU e respeita o teto de chamadas', async () => {
      const { org } = await pronto();
      const sefaz = usarSefaz([
        respostaSoap(138, 'ok', 2, 5, [docResNFe(1, chaveNfe(11)), docResNFe(2, chaveNfe(12))]),
        respostaSoap(138, 'ok', 5, 5, [docResNFe(3, chaveNfe(13)), docResNFe(4, chaveNfe(14)), docResNFe(5, chaveNfe(15))]),
      ]);
      const r = await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      expect(r).toMatchObject({ chamadas: 2, documentos: 5, notasNovas: 5, ultNsu: '000000000000005', maxNsu: '000000000000005' });
      expect([sefaz.ultNsuPedido(0), sefaz.ultNsuPedido(1)]).toEqual(['000000000000000', '000000000000002']);

      // teto: com muita coisa pendente, uma execução não passa de MAX_CHAMADAS_POR_EXECUCAO
      await AppDataSource.getRepository(FiscalConfiguracao).update({ organizacaoId: org.id }, { proximaConsultaEm: null });
      const infinita = Array.from({ length: MAX_CHAMADAS_POR_EXECUCAO + 3 }, (_, i) => respostaSoap(138, 'ok', 6 + i, 9999, [docResNFe(6 + i, chaveNfe(100 + i))]));
      const sefaz2 = usarSefaz(infinita);
      const r2 = await FiscalDistribuicaoService.executar(org.id, 'MANUAL', depois(5));
      expect(r2.chamadas).toBe(MAX_CHAMADAS_POR_EXECUCAO);
      expect(sefaz2.pedidos).toHaveLength(MAX_CHAMADAS_POR_EXECUCAO);
      // há mais documentos, mas NUNCA rajadas seguidas: a próxima execução só depois do intervalo normal (senão a SEFAZ bloqueia com 656)
      expect(r2.proximaConsultaEm!.getTime()).toBe(depois(5 + 60).getTime());
      await expect(FiscalDistribuicaoService.executar(org.id, 'AGENDADA', depois(10))).rejects.toMatchObject({ statusCode: 409 });
    });

    it('falha de rede / SEFAZ fora do ar: não mexe no NSU, registra e tenta de novo só depois', async () => {
      const { org } = await pronto();
      const sefaz = usarSefaz([new Error('ECONNRESET'), { status: 503, corpo: 'indisponivel' }, 'isto nao e xml <<<']);
      const r1 = await FiscalDistribuicaoService.executar(org.id, 'AGENDADA', T0);
      expect(r1).toMatchObject({ sucesso: false, ultNsu: '000000000000000' });
      expect(r1.erro).toMatch(/Não foi possível falar com a SEFAZ/);
      expect(r1.proximaConsultaEm!.getTime()).toBe(depois(30).getTime());
      await expect(FiscalDistribuicaoService.executar(org.id, 'MANUAL', depois(10))).rejects.toMatchObject({ statusCode: 409 });

      const r2 = await FiscalDistribuicaoService.executar(org.id, 'MANUAL', depois(31));
      expect(r2.erro).toMatch(/503/);
      const r3 = await FiscalDistribuicaoService.executar(org.id, 'MANUAL', depois(70));
      expect(r3.sucesso).toBe(false);
      expect(sefaz.pedidos).toHaveLength(3);
      expect((await config(org.id)).ultNsu).toBe('000000000000000');
    });

    it('certificado recusado pela SEFAZ (HTTP 403) vira mensagem clara', async () => {
      const { org } = await pronto();
      usarSefaz([{ status: 403, corpo: '' }]);
      const r = await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      expect(r.erro).toMatch(/recusou o certificado/);
    });

    it('rejeição de outro tipo (ex.: serviço paralisado) não é repetida em laço', async () => {
      const { org } = await pronto();
      const sefaz = usarSefaz([respostaSoap(108, 'Servico Paralisado Momentaneamente', 0, 0)]);
      const r = await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      expect(r).toMatchObject({ sucesso: false, cstat: 108, chamadas: 1 });
      expect(r.proximaConsultaEm!.getTime()).toBe(depois(60).getTime());
      expect(sefaz.pedidos).toHaveLength(1);
    });

    it('NSU nunca recua nem é reiniciado por uma resposta menor', async () => {
      const { org } = await pronto();
      await AppDataSource.getRepository(FiscalConfiguracao).update({ organizacaoId: org.id }, { ultNsu: '000000000000100' });
      usarSefaz([respostaSoap(137, 'Nenhum documento localizado', 0, 0)]);
      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      expect((await config(org.id)).ultNsu).toBe('000000000000100');
    });

    it('duas consultas ao mesmo tempo: a segunda é recusada', async () => {
      const { org } = await pronto();
      let liberar!: () => void;
      const segurar = new Promise<void>((r) => (liberar = r));
      FiscalDistribuicaoService.transporte = async () => {
        await segurar;
        return { status: 200, corpo: respostaSoap(137, 'Nenhum documento localizado', 0, 0) };
      };
      const primeira = FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      await new Promise((r) => setTimeout(r, 200));
      await expect(FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0)).rejects.toThrow(/em andamento/);
      liberar();
      await primeira;
    });

    it('o histórico registra cada consulta com NSU inicial/final, código e contagens', async () => {
      const { org, tokenGerente } = await pronto();
      usarSefaz([respostaSoap(138, 'ok', 1, 1, [docProcNFe(1, chaveNfe(21))])]);
      await FiscalDistribuicaoService.executar(org.id, 'AGENDADA', T0);
      const { body } = await request(app).get('/api/fiscal/consultas').set(auth(tokenGerente));
      expect(body).toHaveLength(1);
      expect(body[0]).toMatchObject({ origem: 'AGENDADA', ambiente: 2, nsuInicial: '000000000000000', nsuFinal: '000000000000001', cstat: 138, documentos: 1, notasNovas: 1, sucesso: true });
    });

    it('POST /consultas/executar usa a mesma regra (e respeita a espera)', async () => {
      const { org, tokenGerente } = await pronto();
      usarSefaz([respostaSoap(137, 'Nenhum documento localizado', 0, 0)]);
      const ok = await request(app).post('/api/fiscal/consultas/executar').set(auth(tokenGerente));
      expect(ok.status).toBe(200);
      expect(ok.body).toMatchObject({ cstat: 137, sucesso: true });
      const de_novo = await request(app).post('/api/fiscal/consultas/executar').set(auth(tokenGerente));
      expect(de_novo.status).toBe(409);
      expect(de_novo.body.message).toMatch(/próxima consulta/);
      expect((await config(org.id)).ultimoCstat).toBe(137);
    });
  });

  // ------------------------------------------------------------------ documentos

  describe('documentos', () => {
    it('resumo → nota completa: completa o mesmo registro sem perder a leitura, e o resumo nunca sobrescreve a completa', async () => {
      const { org } = await pronto();
      const chave = chaveNfe(30);
      usarSefaz([respostaSoap(138, 'ok', 1, 1, [docResNFe(1, chave)]), respostaSoap(138, 'ok', 3, 3, [docProcNFe(2, chave, { valor: '500.00' }), docResNFe(3, chave, { valor: '999.99' })])]);
      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      const nota1 = await AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: { chave } });
      await AppDataSource.getRepository(FiscalNota).update({ id: nota1.id }, { lida: true, observacao: 'conferir com o pedido' });

      const r = await FiscalDistribuicaoService.executar(org.id, 'MANUAL', depois(61));
      expect(r.notasNovas).toBe(0); // a mesma nota, só ficou completa
      const notas = await AppDataSource.getRepository(FiscalNota).find({ where: { organizacaoId: org.id } });
      expect(notas).toHaveLength(1);
      expect(notas[0]).toMatchObject({ id: nota1.id, tipoDocumento: 'COMPLETA', valorTotal: 500, lida: true, observacao: 'conferir com o pedido' });
      const tipos = (await AppDataSource.getRepository(FiscalEmail).find()).map((e) => e.tipo).sort();
      expect(tipos).toEqual(['AVISO', 'XML']);
    });

    it('cancelamento que chega ANTES da nota: a nota nasce cancelada e não gera e-mail', async () => {
      const { org } = await pronto();
      const chave = chaveNfe(31);
      usarSefaz([respostaSoap(138, 'ok', 2, 2, [docProcEvento(1, chave), docProcNFe(2, chave)])]);
      const r = await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      expect(r.cancelamentos).toBe(1);
      const nota = await AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: { chave } });
      expect(nota.situacao).toBe('CANCELADA');
      expect(nota.canceladaEm).not.toBeNull();
      expect(await AppDataSource.getRepository(FiscalEmail).count()).toBe(0);
    });

    it('cancelamento depois da nota marca como cancelada e guarda o evento com protocolo', async () => {
      const { org, tokenGerente } = await pronto();
      const chave = chaveNfe(32);
      usarSefaz([respostaSoap(138, 'ok', 1, 1, [docProcNFe(1, chave)]), respostaSoap(138, 'ok', 2, 2, [docProcEvento(2, chave)])]);
      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', depois(61));
      const nota = await AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: { chave } });
      expect(nota.situacao).toBe('CANCELADA');
      const detalhe = (await request(app).get(`/api/fiscal/notas/${nota.id}`).set(auth(tokenGerente))).body;
      expect(detalhe.eventos).toHaveLength(1);
      expect(detalhe.eventos[0]).toMatchObject({ tipoEvento: '110111', protocolo: '226000000000001' });
      expect(detalhe.xml).toBeUndefined();
    });

    it('resumo de evento não substitui o evento completo já guardado', async () => {
      const { org } = await pronto();
      const chave = chaveNfe(33);
      usarSefaz([respostaSoap(138, 'ok', 2, 2, [docProcEvento(1, chave), docResEvento(2, chave)])]);
      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      const eventos = await AppDataSource.getRepository(FiscalEvento).find();
      expect(eventos).toHaveLength(1);
      expect(eventos[0].xml).toContain('<procEventoNFe');
    });

    it('documento desconhecido ou XML quebrado é ignorado sem derrubar o lote', async () => {
      const { org } = await pronto();
      usarSefaz([respostaSoap(138, 'ok', 3, 3, [{ nsu: 1, schema: 'algumaCoisa_v9.xsd', xml: '<x>1</x>' }, { nsu: 2, schema: 'resNFe_v1.01.xsd', xml: '<resNFe><chNFe>123</chNFe></resNFe>' }, docResNFe(3, chaveNfe(34))])]);
      const r = await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      expect(r).toMatchObject({ sucesso: true, documentos: 3, notasNovas: 1, ultNsu: '000000000000003' });
    });

    it('lista com filtros, busca, paginação, detalhe, XML e DANFE; resumo não tem XML', async () => {
      const { org, tokenGerente } = await pronto();
      const completa = chaveNfe(40);
      const resumo = chaveNfe(41, '99888777000166');
      usarSefaz([respostaSoap(138, 'ok', 3, 3, [docProcNFe(1, completa), docResNFe(2, resumo, { nome: 'OUTRO LAB S/A', valor: '10.00' }), docResNFe(3, chaveNfe(42), { situacao: 3 })])]);
      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      const get = (q: string) => request(app).get(`/api/fiscal/notas${q}`).set(auth(tokenGerente));

      expect((await get('')).body).toMatchObject({ total: 3, pagina: 1, porPagina: 25 });
      expect((await get('?situacao=CANCELADA')).body.total).toBe(1);
      expect((await get('?tipoDocumento=COMPLETA')).body.total).toBe(1);
      expect((await get('?busca=outro lab')).body.notas.map((n: { chave: string }) => n.chave)).toEqual([resumo]);
      expect((await get('?busca=99888777000166')).body.total).toBe(1);
      expect((await get(`?busca=${completa}`)).body.total).toBe(1);
      expect((await get('?emitente=99.888.777/0001-66')).body.total).toBe(1);
      expect((await get('?de=2026-12-05&ate=2026-12-05')).body.total).toBe(3);
      expect((await get('?de=2026-12-06')).body.total).toBe(0);
      expect((await get('?lida=false')).body.total).toBe(3);
      expect((await get('?porPagina=2&pagina=2')).body.notas).toHaveLength(1);
      expect((await get('?situacao=XYZ')).status).toBe(422);
      // a lista nunca carrega XML nem itens
      expect(JSON.stringify((await get('')).body)).not.toContain('nfeProc');

      const nota = await AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: { chave: completa } });
      const detalhe = (await request(app).get(`/api/fiscal/notas/${nota.id}`).set(auth(tokenGerente))).body;
      expect(detalhe.itens).toHaveLength(2);
      expect(detalhe.itens[0]).toMatchObject({ codigo: 'P1', ncm: '30049099', cfop: '5102', quantidade: 2, valorTotal: 21 });

      const xml = await request(app).get(`/api/fiscal/notas/${nota.id}/xml`).set(auth(tokenGerente));
      expect(xml.status).toBe(200);
      expect(xml.headers['content-disposition']).toContain(`NFe${completa}.xml`);
      expect(xml.text).toContain(`Id="NFe${completa}"`);
      const danfe = await request(app).get(`/api/fiscal/notas/${nota.id}/danfe`).set(auth(tokenGerente)).buffer(true).parse((res, cb) => {
        const partes: Buffer[] = [];
        res.on('data', (p: Buffer) => partes.push(p));
        res.on('end', () => cb(null, Buffer.concat(partes)));
      });
      expect(danfe.status).toBe(200);
      expect(danfe.headers['content-type']).toContain('application/pdf');
      expect((danfe.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');

      const soResumo = await AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: { chave: resumo } });
      expect((await request(app).get(`/api/fiscal/notas/${soResumo.id}/xml`).set(auth(tokenGerente))).status).toBe(409);
      expect((await request(app).get(`/api/fiscal/notas/${soResumo.id}/danfe`).set(auth(tokenGerente))).status).toBe(409);
    });

    it('marcar como lida e observação; fornecedores agrupados por CNPJ (cancelada não soma valor)', async () => {
      const { org, tokenGerente } = await pronto();
      usarSefaz([
        respostaSoap(138, 'ok', 4, 4, [docProcNFe(1, chaveNfe(50), { valor: '100.00' }), docProcNFe(2, chaveNfe(51), { valor: '200.50' }), docResNFe(3, chaveNfe(52, '99888777000166'), { nome: 'OUTRO LAB', valor: '50.00' }), docResNFe(4, chaveNfe(53), { valor: '7000.00', situacao: 3 })]),
      ]);
      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      const nota = await AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: { chave: chaveNfe(50) } });
      const res = await request(app).patch(`/api/fiscal/notas/${nota.id}`).set(auth(tokenGerente)).send({ lida: true, observacao: '  chegou avariada  ' });
      expect(res.body).toMatchObject({ lida: true, observacao: 'chegou avariada' });
      expect((await request(app).post('/api/fiscal/notas/marcar-lidas').set(auth(tokenGerente))).body.atualizadas).toBe(3);

      const { body } = await request(app).get('/api/fiscal/fornecedores').set(auth(tokenGerente));
      expect(body).toHaveLength(2);
      expect(body[0]).toMatchObject({ cnpj: CNPJ_FORNECEDOR, nome: 'DISTRIBUIDORA FICTICIA LTDA', quantidade: 3, valorTotal: 300.5 });
      expect(body[1]).toMatchObject({ cnpj: '99888777000166', quantidade: 1, valorTotal: 50 });
    });
  });

  // ------------------------------------------------------------------ e-mails

  describe('fila de e-mails', () => {
    async function comNotaCompleta(extra: Parameters<typeof docProcNFe>[2] = {}, configExtra: Record<string, unknown> = {}) {
      const ctx = await pronto(configExtra);
      usarSefaz([respostaSoap(138, 'ok', 1, 1, [docProcNFe(1, chaveNfe(60), extra)])]);
      await FiscalDistribuicaoService.executar(ctx.org.id, 'MANUAL', T0);
      return ctx;
    }

    it('envia XML + DANFE para os destinatários e marca como enviado', async () => {
      const { org } = await comNotaCompleta();
      const falso = enviadorFalso();
      FiscalEmailService.enviador = falso.enviador;
      expect(await AppDataSource.getRepository(FiscalEmail).count({ where: { situacao: 'PENDENTE' } })).toBe(1);

      const r = await FiscalEmailService.processarFila(org.id, T0);
      expect(r).toMatchObject({ enviados: 1, falhas: 0 });
      const [msg] = falso.enviados;
      expect(msg.to).toEqual(['compras@drogariacenter.com.br']);
      expect(msg.subject).toMatch(/^NF-e 60 — DISTRIBUIDORA FICTICIA LTDA — R\$/);
      expect(msg.attachments.map((a) => a.filename)).toEqual([`NFe${chaveNfe(60)}.xml`, `DANFE-${chaveNfe(60)}.pdf`]);
      expect(msg.attachments[1].content.subarray(0, 4).toString()).toBe('%PDF');
      expect(msg.html).toContain(chaveNfe(60));
      const email = await AppDataSource.getRepository(FiscalEmail).findOneOrFail({ where: {} });
      expect(email).toMatchObject({ situacao: 'ENVIADO', tentativas: 1, porLink: false, erro: null });
      expect(email.enviadoEm).not.toBeNull();

      // não manda de novo
      expect(await FiscalEmailService.processarFila(org.id, T0)).toMatchObject({ enviados: 0 });
      expect(falso.enviados).toHaveLength(1);
    });

    it('sem DANFE quando a opção está desligada', async () => {
      const { org } = await comNotaCompleta({}, { anexarDanfe: false });
      const falso = enviadorFalso();
      FiscalEmailService.enviador = falso.enviador;
      await FiscalEmailService.processarFila(org.id, T0);
      expect(falso.enviados[0].attachments.map((a) => a.filename)).toEqual([`NFe${chaveNfe(60)}.xml`]);
    });

    it('anexos grandes demais: manda um link privado em vez dos arquivos', async () => {
      const { org } = await comNotaCompleta({ preenchimento: 1_300_000 }, { limiteAnexosMb: 1 });
      const falso = enviadorFalso();
      FiscalEmailService.enviador = falso.enviador;
      await FiscalEmailService.processarFila(org.id, T0);
      const [msg] = falso.enviados;
      expect(msg.attachments).toHaveLength(0);
      expect(msg.html).toMatch(/\/gerente\/fiscal\/notas\?nota=/);
      expect(msg.text).toMatch(/link privado|PharmaMind/);
      expect((await AppDataSource.getRepository(FiscalEmail).findOneOrFail({ where: {} })).porLink).toBe(true);
    });

    it('falha de envio: guarda o erro, tenta de novo com espera crescente e para após o limite', async () => {
      const { org } = await comNotaCompleta();
      const falso = enviadorFalso(Array.from({ length: 10 }, () => new Error('535 Authentication failed for user fiscal@x senha=SEGREDO')));
      FiscalEmailService.enviador = falso.enviador;
      const repo = AppDataSource.getRepository(FiscalEmail);

      let agora = T0;
      await FiscalEmailService.processarFila(org.id, agora);
      let email = await repo.findOneOrFail({ where: {} });
      expect(email).toMatchObject({ situacao: 'FALHOU', tentativas: 1 });
      expect(email.erro).toMatch(/Authentication failed/);
      expect(email.proximaTentativaEm!.getTime()).toBe(agora.getTime() + 15 * MIN);

      // antes da hora: não tenta
      await FiscalEmailService.processarFila(org.id, new Date(agora.getTime() + 10 * MIN));
      expect(falso.tentativas).toHaveLength(1);

      for (let i = 2; i <= MAX_TENTATIVAS_EMAIL; i++) {
        agora = new Date(email.proximaTentativaEm!.getTime() + 1000);
        await FiscalEmailService.processarFila(org.id, agora);
        email = await repo.findOneOrFail({ where: {} });
        expect(email.tentativas).toBe(i);
      }
      expect(email.situacao).toBe('FALHOU');
      expect(email.proximaTentativaEm).toBeNull(); // desistiu sozinho; só reenvio manual

      await FiscalEmailService.processarFila(org.id, new Date(agora.getTime() + 24 * 60 * MIN));
      expect(falso.tentativas).toHaveLength(MAX_TENTATIVAS_EMAIL);
    });

    it('reenvio manual volta para a fila e a nota continua com um único registro', async () => {
      const { org, tokenGerente } = await comNotaCompleta();
      const falso = enviadorFalso([new Error('timeout'), null, null]);
      FiscalEmailService.enviador = falso.enviador;
      await FiscalEmailService.processarFila(org.id, T0);
      expect((await AppDataSource.getRepository(FiscalEmail).findOneOrFail({ where: {} })).situacao).toBe('FALHOU');

      const lote = await request(app).post('/api/fiscal/emails/reenviar-falhos').set(auth(tokenGerente));
      expect(lote.status).toBe(202);
      expect(lote.body).toMatchObject({ reenfileirados: 1, fila: { enviados: 1 } });
      let [email] = await AppDataSource.getRepository(FiscalEmail).find();
      expect(email.situacao).toBe('ENVIADO');

      const nota = await AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: {} });
      const de_novo = await request(app).post(`/api/fiscal/notas/${nota.id}/reenviar-email`).set(auth(tokenGerente));
      expect(de_novo.status).toBe(202);
      expect(falso.enviados).toHaveLength(2);
      expect(await AppDataSource.getRepository(FiscalEmail).count()).toBe(1);
      [email] = await AppDataSource.getRepository(FiscalEmail).find();
      expect(email.situacao).toBe('ENVIADO');

      const lista = (await request(app).get('/api/fiscal/emails').set(auth(tokenGerente))).body;
      expect(lista).toHaveLength(1);
      expect(lista[0].nota).toMatchObject({ numero: '60' });
    });

    it('sem SMTP configurado nada se perde: continua pendente e o painel avisa', async () => {
      const { org, tokenGerente } = await comNotaCompleta();
      const r = await FiscalEmailService.processarFila(org.id, T0);
      expect(r).toMatchObject({ enviados: 0, aguardandoSmtp: true });
      expect((await AppDataSource.getRepository(FiscalEmail).findOneOrFail({ where: {} })).situacao).toBe('PENDENTE');
      const painel = (await request(app).get('/api/fiscal/painel').set(auth(tokenGerente))).body;
      expect(painel.emails).toBe('amarelo');
      expect(painel.emailsPendentes).toBe(1);
      expect(painel.alertas.some((a: { texto: string }) => /SMTP/.test(a.texto))).toBe(true);
    });

    it('nota só em resumo gera um AVISO sem anexo (e some se a opção estiver desligada); sem destinatário não enfileira', async () => {
      const a = await pronto();
      usarSefaz([respostaSoap(138, 'ok', 1, 1, [docResNFe(1, chaveNfe(70))])]);
      await FiscalDistribuicaoService.executar(a.org.id, 'MANUAL', T0);
      const falso = enviadorFalso();
      FiscalEmailService.enviador = falso.enviador;
      await FiscalEmailService.processarFila(a.org.id, T0);
      expect(falso.enviados[0].attachments).toHaveLength(0);
      expect(falso.enviados[0].text).toMatch(/RESUMO/);

      await resetDb();
      const b = await pronto({ avisarResumo: false });
      usarSefaz([respostaSoap(138, 'ok', 1, 1, [docResNFe(1, chaveNfe(71))])]);
      await FiscalDistribuicaoService.executar(b.org.id, 'MANUAL', T0);
      expect(await AppDataSource.getRepository(FiscalEmail).count()).toBe(0);

      await resetDb();
      const c = await pronto({ emailsDestino: [] });
      usarSefaz([respostaSoap(138, 'ok', 1, 1, [docProcNFe(1, chaveNfe(72))])]);
      await FiscalDistribuicaoService.executar(c.org.id, 'MANUAL', T0);
      expect(await AppDataSource.getRepository(FiscalEmail).count()).toBe(0);
      expect((await request(app).post(`/api/fiscal/notas/${(await AppDataSource.getRepository(FiscalNota).findOneOrFail({ where: {} })).id}/reenviar-email`).set(auth(c.tokenGerente))).status).toBe(409);
    });
  });

  // ------------------------------------------------------------------ painel, agendador e diagnóstico

  describe('painel, agendador e diagnóstico', () => {
    it('painel traz os indicadores e o semáforo', async () => {
      const { org, tokenGerente } = await pronto();
      usarSefaz([respostaSoap(138, 'ok', 3, 3, [docProcNFe(1, chaveNfe(80), { valor: '100.00' }), docResNFe(2, chaveNfe(81), { valor: '50.00' }), docResNFe(3, chaveNfe(82), { situacao: 3 })])]);
      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', new Date());
      const p = (await request(app).get('/api/fiscal/painel').set(auth(tokenGerente))).body;
      expect(p).toMatchObject({ ambiente: 2, consultaAtiva: true, ultimoCstat: 138, ultNsu: '000000000000003', recebidasHoje: 3, semXml: 1, naoLidas: 3 });
      expect(p.certificado).toMatchObject({ existe: true, situacao: 'VALIDO' });
      expect(['verde', 'amarelo', 'vermelho']).toContain(p.geral);
      expect(p.alertas.some((a: { texto: string }) => /HOMOLOGAÇÃO/.test(a.texto))).toBe(true);
    });

    it('agendador só consulta quem está ligado e já pode consultar', async () => {
      const ligada = await pronto();
      const desligada = await contexto();
      await enviarCert(desligada.tokenAdmin);
      const sefaz = usarSefaz([respostaSoap(137, 'Nenhum documento localizado', 0, 0), respostaSoap(137, 'Nenhum documento localizado', 0, 0)]);

      await FiscalDistribuicaoService.executarAgendadas(T0);
      expect(sefaz.pedidos).toHaveLength(1); // só a org ligada
      await FiscalDistribuicaoService.executarAgendadas(depois(30));
      expect(sefaz.pedidos).toHaveLength(1); // ainda dentro da espera
      await FiscalDistribuicaoService.executarAgendadas(depois(61));
      expect(sefaz.pedidos).toHaveLength(2);
      expect((await config(ligada.org.id)).consultaAtiva).toBe(true);
      expect((await config(desligada.org.id)).ultimaConsultaEm).toBeNull();
    });

    it('agendador não derruba as outras organizações quando uma tem certificado vencido', async () => {
      const ruim = await pronto();
      await AppDataSource.query(`UPDATE fiscal_certificados SET valido_ate = now() - interval '1 day' WHERE organizacao_id = $1`, [ruim.org.id]);
      const boa = await pronto();
      const sefaz = usarSefaz([respostaSoap(137, 'Nenhum documento localizado', 0, 0)]);
      await FiscalDistribuicaoService.executarAgendadas(T0);
      expect(sefaz.pedidos).toHaveLength(1);
      expect((await config(ruim.org.id)).ultimoMotivo).toMatch(/vencido/);
      expect((await config(boa.org.id)).ultimaConsultaEm).not.toBeNull();
    });

    it('ciclo do job consulta e já esvazia a fila de e-mails', async () => {
      await pronto();
      usarSefaz([respostaSoap(138, 'ok', 1, 1, [docProcNFe(1, chaveNfe(90))])]);
      const falso = enviadorFalso();
      FiscalEmailService.enviador = falso.enviador;
      await rodarCicloFiscal();
      expect(falso.enviados).toHaveLength(1);
    });

    it('diagnóstico não expõe certificado, senha, chave de cifra nem credenciais de SMTP', async () => {
      const { org, tokenGerente } = await pronto();
      usarSefaz([new Error('falhou')]);
      await FiscalDistribuicaoService.executar(org.id, 'MANUAL', T0);
      const res = await request(app).get('/api/fiscal/diagnostico').set(auth(tokenGerente));
      expect(res.status).toBe(200);
      const texto = JSON.stringify(res.body);
      expect(res.body.consultasRecentes).toHaveLength(1);
      expect(res.body.smtp).toEqual({ configurado: false, servidor: null });
      for (const proibido of [pfxBom.senha, pfxBom.base64.slice(0, 40), 'PRIVATE KEY', 'pfxCifrado', 'senhaCifrada', 'v1.']) expect(texto).not.toContain(proibido);
    });
  });
});

describe('ErroSefaz', () => {
  it('distingue falha transitória de recusa', () => {
    expect(new ErroSefaz('x', true).transitorio).toBe(true);
    expect(new ErroSefaz('x').transitorio).toBe(false);
  });
});
