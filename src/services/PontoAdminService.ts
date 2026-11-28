import crypto from 'crypto';
import { generateRegistrationOptions, verifyRegistrationResponse, type RegistrationResponseJSON } from '@simplewebauthn/server';
import { IsNull } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { ColaboradorPontoDTO, ConfigPontoDTO } from '../dtos/ponto.dto';
import { MetodoPonto, PontoBiometria, PontoColaborador, PontoConfig, PontoDesafio, PontoTerminal } from '../models/Ponto';
import { Usuario } from '../models/Usuario';
import { AppError } from '../utils/AppError';
import { cifrar, decifrar } from '../utils/cifra';
import { maiorDistanciaEntreAmostras, melhorDistancia } from '../utils/ponto';

/** Quem está fazendo a ação (o gestor logado) — só o nome vai para os registros. */
export interface AutorPonto {
  id: string;
  nome: string;
}

/** Dois rostos mais parecidos que isto são tratados como a mesma pessoa (veja `cadastrarRosto`). */
const DISTANCIA_MESMA_PESSOA = 0.45;
/** As amostras de uma mesma pessoa não podem se afastar mais que isto entre si. */
const DISTANCIA_MAXIMA_ENTRE_AMOSTRAS = 0.6;
const MAX_CREDENCIAIS_DIGITAIS = 3;
const VALIDADE_DESAFIO_MS = 5 * 60 * 1000;

export interface CredencialDigital {
  id: string;
  /** Chave pública (base64url). */
  chavePublica: string;
  contador: number;
  transportes?: string[];
}

const repoConfig = () => AppDataSource.getRepository(PontoConfig);
const repoColab = () => AppDataSource.getRepository(PontoColaborador);
const repoBio = () => AppDataSource.getRepository(PontoBiometria);
const repoTerminal = () => AppDataSource.getRepository(PontoTerminal);
const repoDesafio = () => AppDataSource.getRepository(PontoDesafio);

/** O que o WebAuthn precisa saber do site: de onde veio o pedido (precisa ser uma origem autorizada no CORS). */
export function webauthnDaOrigem(origem: string | undefined) {
  if (!origem || !env.corsOrigins.includes(origem)) {
    throw new AppError('Origem não reconhecida para usar a digital. Abra o sistema pelo endereço oficial.', 400);
  }
  return { origem, rpID: new URL(origem).hostname };
}

export function dadosDigitais(b: PontoBiometria): CredencialDigital {
  return JSON.parse(decifrar(b.dados)) as CredencialDigital;
}

export function amostrasDoRosto(b: PontoBiometria): number[][] {
  return (JSON.parse(decifrar(b.dados)) as { amostras: number[][] }).amostras;
}

export class PontoAdminService {
  // ------------------------------------------------------------- configuração

  /** A configuração da loja; na primeira consulta cria com os valores padrão. */
  static async obterConfig(organizacaoId: string): Promise<PontoConfig> {
    const existente = await repoConfig().findOne({ where: { organizacaoId } });
    if (existente) return existente;
    try {
      // limiteRosto vai explícito: o transformador numérico trata "sem valor" como null, e a coluna é obrigatória.
      return await repoConfig().save(repoConfig().create({ organizacaoId, limiteRosto: 0.5 }));
    } catch (erro) {
      // Duas telas abriram ao mesmo tempo: a outra criou primeiro. Se ainda assim não existir, o erro é outro.
      const criada = await repoConfig().findOne({ where: { organizacaoId } });
      if (!criada) throw erro;
      return criada;
    }
  }

  static async salvarConfig(organizacaoId: string, dados: ConfigPontoDTO): Promise<PontoConfig> {
    const config = await this.obterConfig(organizacaoId);
    Object.assign(config, dados);
    return repoConfig().save(config);
  }

  // ------------------------------------------------------------ colaboradores

  static async listarColaboradores(organizacaoId: string) {
    const [usuarios, configs, biometrias] = await Promise.all([
      AppDataSource.getRepository(Usuario).find({ where: { organizacaoId, ativo: true }, order: { nome: 'ASC' } }),
      repoColab().find({ where: { organizacaoId } }),
      repoBio().find({ where: { organizacaoId }, select: ['id', 'usuarioId', 'tipo', 'atualizadoEm'] }),
    ]);
    return usuarios.map((u) => {
      const config = configs.find((c) => c.usuarioId === u.id) ?? null;
      const dele = biometrias.filter((b) => b.usuarioId === u.id);
      return {
        usuarioId: u.id,
        nome: u.nome,
        icone: u.icone,
        perfil: u.perfil,
        codigo: u.codigo,
        config: config && {
          metodo: config.metodo,
          ativo: config.ativo,
          consentimentoEm: config.consentimentoEm,
          consentimentoPorNome: config.consentimentoPorNome,
        },
        biometria: {
          cadastrada: dele.some((b) => b.tipo === config?.metodo),
          quantidade: dele.filter((b) => b.tipo === config?.metodo).length,
          atualizadoEm: dele.length ? new Date(Math.max(...dele.map((b) => b.atualizadoEm.getTime()))) : null,
        },
      };
    });
  }

  private static async usuarioDaOrganizacao(organizacaoId: string, usuarioId: string): Promise<Usuario> {
    const usuario = await AppDataSource.getRepository(Usuario).findOne({ where: { id: usuarioId, organizacaoId } });
    if (!usuario || !usuario.ativo) throw AppError.notFound('Funcionário', usuarioId);
    return usuario;
  }

  /** Escolha do método (rosto ou digital), ativação e consentimento — o cadastro que o gestor faz. */
  static async configurarColaborador(organizacaoId: string, usuarioId: string, dados: ColaboradorPontoDTO, autor: AutorPonto) {
    await this.usuarioDaOrganizacao(organizacaoId, usuarioId);
    const config = (await repoColab().findOne({ where: { organizacaoId, usuarioId } })) ?? repoColab().create({ organizacaoId, usuarioId, consentimentoEm: null, consentimentoPorNome: null });

    config.metodo = dados.metodo;
    config.ativo = dados.ativo;
    if (dados.consentimento === true && !config.consentimentoEm) {
      config.consentimentoEm = new Date();
      config.consentimentoPorNome = autor.nome;
    }
    if (dados.consentimento === false) {
      config.consentimentoEm = null;
      config.consentimentoPorNome = null;
    }
    await repoColab().save(config);

    // A biometria do método que a pessoa NÃO usa mais não fica guardada; revogar o consentimento apaga tudo.
    const apagar = dados.consentimento === false ? { organizacaoId, usuarioId } : { organizacaoId, usuarioId, tipo: dados.metodo === MetodoPonto.FACIAL ? MetodoPonto.DIGITAL : MetodoPonto.FACIAL };
    await repoBio().delete(apagar);
    return config;
  }

  private static async colaboradorPronto(organizacaoId: string, usuarioId: string, metodo: MetodoPonto): Promise<PontoColaborador> {
    const config = await repoColab().findOne({ where: { organizacaoId, usuarioId } });
    if (!config) throw new AppError('Escolha primeiro o método de ponto desta pessoa (rosto ou digital).', 409);
    if (config.metodo !== metodo) throw new AppError(`Esta pessoa está configurada para ${config.metodo === MetodoPonto.FACIAL ? 'reconhecimento facial' : 'digital'}.`, 409);
    if (!config.consentimentoEm) throw new AppError('Registre antes o consentimento da pessoa para o uso da biometria.', 409);
    return config;
  }

  /** Remove tudo o que identifica a pessoa (a configuração e o histórico de batidas ficam). */
  static async removerBiometria(organizacaoId: string, usuarioId: string) {
    await this.usuarioDaOrganizacao(organizacaoId, usuarioId);
    await repoBio().delete({ organizacaoId, usuarioId });
  }

  // ----------------------------------------------------------- cadastro: rosto

  /**
   * Guarda o rosto (3 a 8 amostras lidas pelo navegador), cifrado. Recusa:
   *  - amostras que não parecem da mesma pessoa (alguém atravessou a câmera, foto ruim);
   *  - um rosto que já está cadastrado para OUTRA pessoa (evita bater o ponto pelo colega).
   */
  static async cadastrarRosto(organizacaoId: string, usuarioId: string, amostras: number[][]) {
    await this.usuarioDaOrganizacao(organizacaoId, usuarioId);
    await this.colaboradorPronto(organizacaoId, usuarioId, MetodoPonto.FACIAL);

    if (maiorDistanciaEntreAmostras(amostras) > DISTANCIA_MAXIMA_ENTRE_AMOSTRAS) {
      throw new AppError('As fotos não parecem ser da mesma pessoa. Refaça a captura com só uma pessoa em frente à câmera.', 422);
    }

    const dosOutros = await repoBio().find({ where: { organizacaoId, tipo: MetodoPonto.FACIAL } });
    for (const outro of dosOutros) {
      if (outro.usuarioId === usuarioId) continue;
      if (melhorDistancia(amostrasDoRosto(outro), amostras[0]) < DISTANCIA_MESMA_PESSOA) {
        const dono = await AppDataSource.getRepository(Usuario).findOne({ where: { id: outro.usuarioId } });
        throw new AppError(`Este rosto já está cadastrado para ${dono?.nome ?? 'outra pessoa'}.`, 409);
      }
    }

    await repoBio().delete({ organizacaoId, usuarioId, tipo: MetodoPonto.FACIAL });
    await repoBio().save(repoBio().create({ organizacaoId, usuarioId, tipo: MetodoPonto.FACIAL, dados: cifrar(JSON.stringify({ amostras })) }));
    logger.info('Rosto cadastrado para o ponto', { organizacaoId, usuarioId, amostras: amostras.length });
  }

  // --------------------------------------------------------- cadastro: digital

  /**
   * Primeira metade do cadastro da digital (WebAuthn). Pede um autenticador "cross-platform": o celular da
   * pessoa (o navegador mostra um QR) ou uma chave de segurança com digital — não o Windows Hello do
   * computador da loja, que serviria a qualquer um que o use.
   */
  static async iniciarCadastroDigital(organizacaoId: string, usuarioId: string, origem: string | undefined) {
    const usuario = await this.usuarioDaOrganizacao(organizacaoId, usuarioId);
    await this.colaboradorPronto(organizacaoId, usuarioId, MetodoPonto.DIGITAL);
    const { rpID } = webauthnDaOrigem(origem);

    const existentes = (await repoBio().find({ where: { organizacaoId, usuarioId, tipo: MetodoPonto.DIGITAL } })).map(dadosDigitais);
    if (existentes.length >= MAX_CREDENCIAIS_DIGITAIS) {
      throw new AppError(`Já há ${MAX_CREDENCIAIS_DIGITAIS} digitais cadastradas. Remova a biometria para cadastrar de novo.`, 409);
    }

    const opcoes = await generateRegistrationOptions({
      rpName: 'PharmaMind',
      rpID,
      userName: usuario.nome,
      userID: new TextEncoder().encode(usuario.id),
      attestationType: 'none',
      excludeCredentials: existentes.map((c) => ({ id: c.id, transports: c.transportes })),
      authenticatorSelection: { authenticatorAttachment: 'cross-platform', userVerification: 'required', residentKey: 'discouraged' },
    });
    const desafio = await repoDesafio().save(
      repoDesafio().create({ organizacaoId, usuarioId, terminalId: null, finalidade: 'CADASTRO_DIGITAL', desafio: opcoes.challenge, prova: null, expiraEm: new Date(Date.now() + VALIDADE_DESAFIO_MS) }),
    );
    return { desafioId: desafio.id, opcoes };
  }

  static async confirmarCadastroDigital(organizacaoId: string, usuarioId: string, desafioId: string, resposta: RegistrationResponseJSON, origem: string | undefined) {
    await this.usuarioDaOrganizacao(organizacaoId, usuarioId);
    await this.colaboradorPronto(organizacaoId, usuarioId, MetodoPonto.DIGITAL);
    const { origem: origemOk, rpID } = webauthnDaOrigem(origem);

    const desafio = await repoDesafio().findOne({ where: { id: desafioId, organizacaoId, usuarioId, finalidade: 'CADASTRO_DIGITAL' } });
    if (!desafio || desafio.usadoEm || desafio.expiraEm.getTime() < Date.now()) throw new AppError('Este cadastro expirou. Comece de novo.', 410);
    const marcado = await repoDesafio().update({ id: desafio.id, usadoEm: IsNull() }, { usadoEm: new Date() });
    if (!marcado.affected) throw new AppError('Este cadastro já foi usado. Comece de novo.', 410);

    let verificacao;
    try {
      verificacao = await verifyRegistrationResponse({ response: resposta, expectedChallenge: desafio.desafio, expectedOrigin: origemOk, expectedRPID: rpID, requireUserVerification: true });
    } catch (erro) {
      logger.warn('Cadastro de digital recusado', { organizacaoId, usuarioId, erro: erro instanceof Error ? erro.message : String(erro) });
      throw new AppError('Não foi possível confirmar a digital neste aparelho. Tente de novo.', 422);
    }
    if (!verificacao.verified) throw new AppError('A digital não foi confirmada.', 422);

    const { credential } = verificacao.registrationInfo;
    const dados: CredencialDigital = {
      id: credential.id,
      chavePublica: Buffer.from(credential.publicKey).toString('base64url'),
      contador: credential.counter,
      transportes: credential.transports,
    };
    await repoBio().save(repoBio().create({ organizacaoId, usuarioId, tipo: MetodoPonto.DIGITAL, dados: cifrar(JSON.stringify(dados)) }));
    logger.info('Digital cadastrada para o ponto', { organizacaoId, usuarioId });
  }

  // ----------------------------------------------------------------- aparelhos

  /** Autoriza um aparelho da loja. O token volta UMA vez, para ficar guardado no próprio aparelho. */
  static async criarTerminal(organizacaoId: string, nome: string, autor: AutorPonto) {
    const token = crypto.randomBytes(32).toString('base64url');
    const terminal = await repoTerminal().save(repoTerminal().create({ organizacaoId, nome, tokenHash: hashDoToken(token), criadoPorNome: autor.nome, ativo: true, ultimoUsoEm: null }));
    return { terminal: resumoTerminal(terminal), token };
  }

  static async listarTerminais(organizacaoId: string) {
    const lista = await repoTerminal().find({ where: { organizacaoId }, order: { criadoEm: 'DESC' } });
    return lista.map(resumoTerminal);
  }

  static async alterarTerminal(organizacaoId: string, id: string, ativo: boolean) {
    const resultado = await repoTerminal().update({ id, organizacaoId }, { ativo });
    if (!resultado.affected) throw AppError.notFound('Aparelho', id);
  }

  /** Acha o aparelho pelo token que ele guardou; null se não existir ou tiver sido revogado. */
  static async terminalPorToken(token: string): Promise<PontoTerminal | null> {
    return repoTerminal().findOne({ where: { tokenHash: hashDoToken(token), ativo: true } });
  }
}

export const hashDoToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

function resumoTerminal(t: PontoTerminal) {
  return { id: t.id, nome: t.nome, ativo: t.ativo, criadoPorNome: t.criadoPorNome, ultimoUsoEm: t.ultimoUsoEm, criadoEm: t.criadoEm };
}
