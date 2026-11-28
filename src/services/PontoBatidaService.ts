import crypto from 'crypto';
import { generateAuthenticationOptions, verifyAuthenticationResponse, type AuthenticationResponseJSON } from '@simplewebauthn/server';
import { IsNull } from 'typeorm';
import { AppDataSource } from '../config/data-source';
import { logger } from '../config/logger';
import { BaterDTO } from '../dtos/ponto.dto';
import { MetodoPonto, MetodoRegistro, OrigemBatida, PontoBiometria, PontoColaborador, PontoConfig, PontoDesafio, PontoRegistro, PontoTerminal, TipoBatida } from '../models/Ponto';
import { Organizacao } from '../models/Organizacao';
import { Usuario } from '../models/Usuario';
import { AppError } from '../utils/AppError';
import { cifrar } from '../utils/cifra';
import { diaLocal, distanciaEmMetros, horaLocal, inicioDoDiaLocal, melhorDistancia } from '../utils/ponto';
import { amostrasDoRosto, CredencialDigital, dadosDigitais, PontoAdminService, webauthnDaOrigem } from './PontoAdminService';

const VALIDADE_DESAFIO_MS = 2 * 60 * 1000;
/** Quanto de imprecisão da localização ainda aceitamos (computador sem GPS costuma ter centenas de metros). */
const PRECISAO_MAXIMA_METROS = 1000;
const TAMANHO_MAXIMO_FOTO = 150 * 1024;

/** A ordem de um dia comum de trabalho; depois da quarta batida recomeça. */
const SEQUENCIA: TipoBatida[] = [TipoBatida.ENTRADA, TipoBatida.SAIDA_INTERVALO, TipoBatida.RETORNO_INTERVALO, TipoBatida.SAIDA];
const PROVAS = ['PISCAR', 'VIRAR_ESQUERDA', 'VIRAR_DIREITA'];

const repoDesafio = () => AppDataSource.getRepository(PontoDesafio);
const repoBio = () => AppDataSource.getRepository(PontoBiometria);

export interface TerminalAutenticado {
  id: string;
  organizacaoId: string;
  nome: string;
}

/** Decodifica a foto e confere que é mesmo um JPEG pequeno (não aceita qualquer coisa só porque veio em base64). */
function lerFoto(foto: string): Buffer {
  const base64 = foto.replace(/^data:image\/jpeg;base64,/, '');
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length < 100 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new AppError('A foto da batida não é uma imagem JPEG válida.', 422);
  if (bytes.length > TAMANHO_MAXIMO_FOTO) throw new AppError('A foto da batida é grande demais.', 422);
  return bytes;
}

export class PontoBatidaService {
  /** Quem aparece na tela do aparelho: ativos, com consentimento e com a biometria do método escolhido já cadastrada. */
  static async listarParaTerminal(terminal: TerminalAutenticado) {
    const { organizacaoId } = terminal;
    const [colabs, biometrias, usuarios, config, organizacao] = await Promise.all([
      AppDataSource.getRepository(PontoColaborador).find({ where: { organizacaoId, ativo: true } }),
      repoBio().find({ where: { organizacaoId }, select: ['usuarioId', 'tipo'] }),
      AppDataSource.getRepository(Usuario).find({ where: { organizacaoId, ativo: true } }),
      PontoAdminService.obterConfig(organizacaoId),
      AppDataSource.getRepository(Organizacao).findOne({ where: { id: organizacaoId } }),
    ]);
    const colaboradores = colabs
      .filter((c) => c.consentimentoEm && biometrias.some((b) => b.usuarioId === c.usuarioId && b.tipo === c.metodo))
      .flatMap((c) => {
        const u = usuarios.find((x) => x.id === c.usuarioId);
        return u ? [{ usuarioId: u.id, nome: u.nome, icone: u.icone, metodo: c.metodo }] : [];
      })
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
    return {
      terminal: { id: terminal.id, nome: terminal.nome },
      organizacao: organizacao?.nome ?? '',
      exigeFoto: config.exigirFoto,
      exigeLocal: config.exigirLocal,
      colaboradores,
    };
  }

  /**
   * A pessoa tocou no próprio nome: abre um "pedido de batida" de uso único, válido por 2 minutos. No rosto
   * ele traz o movimento da prova de vida; na digital, o desafio que o aparelho dela vai assinar.
   */
  static async iniciar(terminal: TerminalAutenticado, usuarioId: string, origem: string | undefined) {
    const { organizacaoId } = terminal;
    const colab = await AppDataSource.getRepository(PontoColaborador).findOne({ where: { organizacaoId, usuarioId, ativo: true } });
    if (!colab || !colab.consentimentoEm) throw new AppError('Esta pessoa não está habilitada para bater ponto.', 403);
    const biometrias = await repoBio().find({ where: { organizacaoId, usuarioId, tipo: colab.metodo } });
    if (!biometrias.length) throw new AppError('Esta pessoa ainda não tem biometria cadastrada. Procure o gestor.', 409);
    const config = await PontoAdminService.obterConfig(organizacaoId);

    // Limpeza barata: pedidos de mais de um dia já não servem pra nada.
    await repoDesafio().createQueryBuilder().delete().where('criado_em < :limite', { limite: new Date(Date.now() - 24 * 3600 * 1000) }).execute();

    let desafio = crypto.randomBytes(24).toString('base64url');
    let webauthn: unknown;
    if (colab.metodo === MetodoPonto.DIGITAL) {
      const { rpID } = webauthnDaOrigem(origem);
      const credenciais = biometrias.map(dadosDigitais);
      const opcoes = await generateAuthenticationOptions({ rpID, allowCredentials: credenciais.map((c) => ({ id: c.id, transports: c.transportes })), userVerification: 'required' });
      desafio = opcoes.challenge;
      webauthn = opcoes;
    }
    const prova = colab.metodo === MetodoPonto.FACIAL && config.exigirProvaDeVida ? PROVAS[crypto.randomInt(PROVAS.length)] : null;

    const salvo = await repoDesafio().save(repoDesafio().create({ organizacaoId, usuarioId, terminalId: terminal.id, finalidade: 'BATIDA', desafio, prova, expiraEm: new Date(Date.now() + VALIDADE_DESAFIO_MS) }));
    return { desafioId: salvo.id, metodo: colab.metodo, prova, expiraEm: salvo.expiraEm, webauthn };
  }

  /** Confere a pessoa, o local e a foto, e grava a batida. Qualquer recusa gasta o pedido — a pessoa recomeça. */
  static async bater(terminal: TerminalAutenticado, dados: BaterDTO, origem: string | undefined) {
    const { organizacaoId } = terminal;
    const desafio = await repoDesafio().findOne({ where: { id: dados.desafioId, organizacaoId, terminalId: terminal.id, finalidade: 'BATIDA' } });
    if (!desafio || desafio.usadoEm || desafio.expiraEm.getTime() < Date.now()) throw new AppError('Esta batida expirou. Toque no seu nome e tente de novo.', 410);
    const gasto = await repoDesafio().update({ id: desafio.id, usadoEm: IsNull() }, { usadoEm: new Date() });
    if (!gasto.affected) throw new AppError('Esta batida já foi usada. Toque no seu nome e tente de novo.', 410);

    const usuarioId = desafio.usuarioId;
    const [colab, config, usuario, organizacao] = await Promise.all([
      AppDataSource.getRepository(PontoColaborador).findOne({ where: { organizacaoId, usuarioId, ativo: true } }),
      PontoAdminService.obterConfig(organizacaoId),
      AppDataSource.getRepository(Usuario).findOne({ where: { id: usuarioId, organizacaoId, ativo: true } }),
      AppDataSource.getRepository(Organizacao).findOne({ where: { id: organizacaoId } }),
    ]);
    if (!colab || !usuario) throw new AppError('Esta pessoa não está habilitada para bater ponto.', 403);
    const biometrias = await repoBio().find({ where: { organizacaoId, usuarioId, tipo: colab.metodo } });
    if (!biometrias.length) throw new AppError('Esta pessoa não tem biometria cadastrada.', 409);

    // ---- 1) quem é: rosto ou digital
    let metodo: MetodoRegistro;
    let distancia: number | null = null;
    if (colab.metodo === MetodoPonto.FACIAL) {
      metodo = MetodoRegistro.FACIAL;
      if (!dados.descritor) throw new AppError('O rosto não foi enviado.', 422);
      if (config.exigirProvaDeVida && (!desafio.prova || dados.provaFeita !== desafio.prova)) throw new AppError('A prova de vida não foi concluída. Tente de novo.', 422);
      distancia = melhorDistancia(biometrias.flatMap(amostrasDoRosto), dados.descritor);
      if (distancia > config.limiteRosto) {
        logger.warn('Rosto não reconhecido no ponto', { organizacaoId, usuarioId, distancia });
        throw new AppError('Rosto não reconhecido. Olhe de frente para a câmera, com boa luz, e tente de novo.', 401);
      }
    } else {
      metodo = MetodoRegistro.DIGITAL;
      await this.verificarDigital(biometrias, desafio, dados.webauthn as AuthenticationResponseJSON | undefined, origem);
    }

    // ---- 2) foto e local
    const foto = config.exigirFoto ? (dados.foto ? lerFoto(dados.foto) : (() => { throw new AppError('A foto da batida é obrigatória.', 422); })()) : dados.foto ? lerFoto(dados.foto) : null;
    if (config.exigirLocal) {
      if (!dados.local) throw new AppError('Esta loja exige a localização. Permita o acesso à localização no navegador.', 422);
      if (dados.local.precisao !== undefined && dados.local.precisao > PRECISAO_MAXIMA_METROS) throw new AppError('A localização do aparelho está imprecisa demais. Tente de novo em alguns segundos.', 422);
      const longe = distanciaEmMetros(config.latitude!, config.longitude!, dados.local.latitude, dados.local.longitude);
      if (longe > config.raioMetros) throw new AppError(`Você está fora da área da loja (${Math.round(longe)} m do ponto; o limite é ${config.raioMetros} m).`, 403);
    }

    // ---- 3) grava, numerando e conferindo o intervalo sob trava (duas batidas juntas não furam a regra)
    const agora = new Date();
    const registro = await AppDataSource.transaction(async (m) => {
      await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [organizacaoId]);

      const hoje = diaLocal(agora, config.fusoHorario);
      const doDia = await m
        .getRepository(PontoRegistro)
        .createQueryBuilder('r')
        .where('r.organizacao_id = :o AND r.usuario_id = :u AND r.registrado_em >= :ini AND r.registrado_em < :fim AND r.tipo != :cancel', {
          o: organizacaoId,
          u: usuarioId,
          ini: inicioDoDiaLocal(hoje, config.fusoHorario),
          fim: new Date(inicioDoDiaLocal(hoje, config.fusoHorario).getTime() + 26 * 3600 * 1000),
          cancel: TipoBatida.CANCELAMENTO,
        })
        .orderBy('r.registrado_em', 'ASC')
        .getMany();
      const cancelados = doDia.length
        ? new Set((await m.getRepository(PontoRegistro).find({ where: doDia.map((r) => ({ organizacaoId, cancelaRegistroId: r.id })), select: ['cancelaRegistroId'] })).map((c) => c.cancelaRegistroId))
        : new Set<string | null>();
      // 26h cobre o dia mais longo (horário de verão); o filtro final é pelo dia local exato.
      const validos = doDia.filter((r) => !cancelados.has(r.id) && diaLocal(r.registradoEm, config.fusoHorario) === hoje);

      const ultimo = validos[validos.length - 1];
      if (ultimo && (agora.getTime() - ultimo.registradoEm.getTime()) / 1000 < config.intervaloMinimoSegundos) {
        throw new AppError('Você acabou de bater o ponto. Aguarde um instante antes de bater de novo.', 409);
      }

      const [{ proximo }] = (await m.query('SELECT COALESCE(MAX(nsr), 0) + 1 AS proximo FROM ponto_registros WHERE organizacao_id = $1', [organizacaoId])) as Array<{ proximo: string }>;
      return m.getRepository(PontoRegistro).save(
        m.getRepository(PontoRegistro).create({
          organizacaoId,
          nsr: Number(proximo),
          usuarioId,
          usuarioNome: usuario.nome,
          tipo: SEQUENCIA[validos.length % SEQUENCIA.length],
          registradoEm: agora,
          origem: OrigemBatida.TERMINAL,
          metodo,
          terminalId: terminal.id,
          distancia,
          latitude: dados.local?.latitude ?? null,
          longitude: dados.local?.longitude ?? null,
          precisaoMetros: dados.local?.precisao !== undefined ? Math.round(dados.local.precisao) : null,
          foto,
          justificativa: null,
          criadoPorNome: null,
          cancelaRegistroId: null,
        }),
      );
    });

    logger.info('Ponto registrado', { organizacaoId, usuarioId, nsr: registro.nsr, tipo: registro.tipo, metodo });
    return {
      comprovante: {
        nsr: registro.nsr,
        organizacao: organizacao?.nome ?? '',
        nome: usuario.nome,
        tipo: registro.tipo,
        registradoEm: registro.registradoEm,
        dia: diaLocal(registro.registradoEm, config.fusoHorario),
        hora: horaLocal(registro.registradoEm, config.fusoHorario),
        metodo,
      },
    };
  }

  /** Confere a resposta do aparelho da pessoa contra as credenciais dela e atualiza o contador anti-clonagem. */
  private static async verificarDigital(biometrias: PontoBiometria[], desafio: PontoDesafio, resposta: AuthenticationResponseJSON | undefined, origem: string | undefined) {
    if (!resposta) throw new AppError('A digital não foi enviada.', 422);
    const { origem: origemOk, rpID } = webauthnDaOrigem(origem);
    const alvo = biometrias.find((b) => dadosDigitais(b).id === resposta.id);
    if (!alvo) throw new AppError('Esta digital não está cadastrada para esta pessoa.', 401);
    const credencial = dadosDigitais(alvo);

    let verificacao;
    try {
      verificacao = await verifyAuthenticationResponse({
        response: resposta,
        expectedChallenge: desafio.desafio,
        expectedOrigin: origemOk,
        expectedRPID: rpID,
        requireUserVerification: true,
        credential: { id: credencial.id, publicKey: Buffer.from(credencial.chavePublica, 'base64url'), counter: credencial.contador, transports: credencial.transportes as never },
      });
    } catch (erro) {
      logger.warn('Digital recusada no ponto', { erro: erro instanceof Error ? erro.message : String(erro) });
      throw new AppError('Digital não reconhecida. Tente de novo.', 401);
    }
    if (!verificacao.verified) throw new AppError('Digital não reconhecida.', 401);

    const atualizada: CredencialDigital = { ...credencial, contador: verificacao.authenticationInfo.newCounter };
    await repoBio().update({ id: alvo.id }, { dados: cifrar(JSON.stringify(atualizada)) });
  }
}

export type { PontoConfig, PontoTerminal };
