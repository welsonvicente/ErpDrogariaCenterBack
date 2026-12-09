import { AppDataSource } from '../config/data-source';
import { env } from '../config/env';
import { SalvarConfiguracaoFiscalDTO, SalvarEnvioXmlDTO } from '../dtos/fiscal.dto';
import { FiscalCertificado, FiscalConfiguracao } from '../models/Fiscal';
import { Usuario } from '../models/Usuario';
import { AppError } from '../utils/AppError';
import { cifrar, decifrar, segredoFiscal } from '../utils/cifra';
import { ErroCertificado, lerPfx, situacaoDoCertificado } from '../utils/fiscal/certificado';
import { AuditoriaService } from './AuditoriaService';

export const CNPJ_PADRAO = '45595257000171';
const UF_PADRAO_PE = 26;

const configs = () => AppDataSource.getRepository(FiscalConfiguracao);
const certificados = () => AppDataSource.getRepository(FiscalCertificado);

/** Quem fez a ação, para a trilha de auditoria. */
export interface AutorFiscal {
  nome: string;
  email: string | null;
}

export async function autorDe(usuarioId: string): Promise<AutorFiscal> {
  const usuario = await AppDataSource.getRepository(Usuario).findOne({ where: { id: usuarioId } });
  return { nome: usuario?.nome ?? 'Usuário', email: usuario?.email ?? null };
}

export class FiscalConfigService {
  /** A configuração nasce desligada, em homologação, no CNPJ da Drogaria Center. */
  static async obterOuCriar(organizacaoId: string): Promise<FiscalConfiguracao> {
    const existente = await configs().findOne({ where: { organizacaoId } });
    if (existente) return existente;
    try {
      return await configs().save(configs().create({ organizacaoId, cnpj: CNPJ_PADRAO, ufAutor: UF_PADRAO_PE }));
    } catch {
      // duas telas abrindo ao mesmo tempo: a outra criou primeiro
      return (await configs().findOneOrFail({ where: { organizacaoId } }));
    }
  }

  static async obter(organizacaoId: string) {
    const config = await this.obterOuCriar(organizacaoId);
    return { ...this.publica(config), smtpConfigurado: !!env.smtp.host && !!env.smtp.from };
  }

  /** Só o que a tela precisa — nada de certificado, senha ou segredo. */
  static publica(config: FiscalConfiguracao) {
    return {
      cnpj: config.cnpj,
      ufAutor: config.ufAutor,
      ambiente: config.ambiente,
      consultaAtiva: config.consultaAtiva,
      intervaloMinutos: config.intervaloMinutos,
      emailsDestino: config.emailsDestino,
      enviarEmail: config.enviarEmail,
      emailTrier: config.emailTrier,
      automaticoAPartirDe: config.automaticoAPartirDe,
      avisarResumo: config.avisarResumo,
      anexarDanfe: config.anexarDanfe,
      limiteAnexosMb: config.limiteAnexosMb,
      modoEnvioXml: config.modoEnvioXml,
      horarioEnvioLote: config.horarioEnvioLote,
      ultimoLoteEm: config.ultimoLoteEm,
      cienciaAutomatica: config.cienciaAutomatica,
      ultNsu: config.ultNsu,
      maxNsu: config.maxNsu,
      proximaConsultaEm: config.proximaConsultaEm,
      bloqueadoAte: config.bloqueadoAte,
      ultimaConsultaEm: config.ultimaConsultaEm,
      ultimoCstat: config.ultimoCstat,
      ultimoMotivo: config.ultimoMotivo,
    };
  }

  static async salvar(organizacaoId: string, dados: SalvarConfiguracaoFiscalDTO, autor: AutorFiscal) {
    const config = await this.obterOuCriar(organizacaoId);
    const cert = await this.certificadoAtivo(organizacaoId);

    if ((dados.consultaAtiva || dados.ambiente === 1) && !cert) {
      throw new AppError('Envie o certificado digital antes de ligar a consulta ou usar o ambiente de produção.', 409);
    }
    if (dados.cienciaAutomatica && !cert) {
      throw new AppError('Envie o certificado digital antes de ligar a ciência automática.', 409);
    }
    if (dados.consultaAtiva && cert && cert.validoAte.getTime() < Date.now()) {
      throw new AppError('O certificado digital está vencido. Envie um novo antes de ligar a consulta.', 409);
    }
    if (cert?.cnpj && cert.cnpj.slice(0, 8) !== dados.cnpj.slice(0, 8)) {
      throw new AppError('O CNPJ informado não combina com o do certificado digital enviado.', 409);
    }
    // Trocar de CNPJ ou de ambiente muda o "mundo" do NSU: recomeçar do zero seria o certo, mas isso é decisão
    // consciente (pode reler meses de notas) — então só bloqueamos e pedimos para a gestão fazer de propósito.
    if ((dados.cnpj !== config.cnpj || dados.ambiente !== config.ambiente) && config.ultNsu !== '000000000000000') {
      throw new AppError('Já existem consultas feitas com o CNPJ/ambiente atuais. Para trocar, fale com o suporte (o controle de NSU não pode ser reiniciado por aqui).', 409);
    }

    const ligouAgora = dados.consultaAtiva && !config.consultaAtiva;
    Object.assign(config, dados);
    if (ligouAgora) config.proximaConsultaEm = null;
    await configs().save(config);

    await AuditoriaService.registrar(
      organizacaoId,
      autor,
      'fiscal.configuracao_alterada',
      `Monitor Fiscal: consulta ${dados.consultaAtiva ? 'ligada' : 'desligada'}, ciência automática ${dados.cienciaAutomatica ?? config.cienciaAutomatica ? 'ligada' : 'desligada'}, ambiente ${dados.ambiente === 1 ? 'produção' : 'homologação'}, intervalo ${dados.intervaloMinutos} min.`,
    );
    return this.obter(organizacaoId);
  }

  /**
   * Envio dos XML: só o modo, o horário do lote e os destinatários. Não mexe na consulta à SEFAZ (NSU, intervalo) nem no e-mail
   * do Trier. Trocar o horário nunca reenvia o que já foi enviado: o lote só reúne o que continua pendente.
   */
  static async salvarEnvioXml(organizacaoId: string, dados: SalvarEnvioXmlDTO, autor: AutorFiscal) {
    const config = await this.obterOuCriar(organizacaoId);
    const antes = `${config.modoEnvioXml} ${config.horarioEnvioLote}`;
    config.modoEnvioXml = dados.modoEnvioXml;
    config.horarioEnvioLote = dados.horarioEnvioLote;
    if (dados.emailsDestino) config.emailsDestino = dados.emailsDestino;
    await configs().save(config);
    await AuditoriaService.registrar(
      organizacaoId,
      autor,
      'fiscal.envio_xml_alterado',
      `Monitor Fiscal: envio de XML ${dados.modoEnvioXml === 'LOTE' ? `em lote às ${dados.horarioEnvioLote}` : 'imediato'} (antes: ${antes}).`,
    );
    return this.obter(organizacaoId);
  }

  // -------------------------------------------------------------- certificado

  static certificadoAtivo(organizacaoId: string) {
    return certificados().findOne({ where: { organizacaoId, ativo: true }, order: { criadoEm: 'DESC' } });
  }

  /** Dados do certificado SEM o arquivo nem a senha. */
  static async statusCertificado(organizacaoId: string) {
    const cert = await this.certificadoAtivo(organizacaoId);
    if (!cert) return { existe: false as const };
    const { situacao, diasParaVencer } = situacaoDoCertificado(cert.validoDe, cert.validoAte);
    return {
      existe: true as const,
      titular: cert.titular,
      cnpj: cert.cnpj,
      validoDe: cert.validoDe,
      validoAte: cert.validoAte,
      situacao,
      diasParaVencer,
      enviadoPor: cert.enviadoPor,
      enviadoEm: cert.criadoEm,
    };
  }

  static async enviarCertificado(organizacaoId: string, arquivoBase64: string, senha: string, autor: AutorFiscal) {
    const config = await this.obterOuCriar(organizacaoId);
    const pfx = Buffer.from(arquivoBase64.replace(/^data:[^,]*,/, ''), 'base64');
    let lido;
    try {
      lido = lerPfx(pfx, senha);
    } catch (erro) {
      if (erro instanceof ErroCertificado) throw new AppError(erro.message, 422);
      throw erro;
    }
    const agora = new Date();
    if (lido.validoAte < agora) throw new AppError(`Este certificado venceu em ${lido.validoAte.toLocaleDateString('pt-BR')}. Envie um certificado válido.`, 422);
    if (lido.validoDe > agora) throw new AppError(`Este certificado só vale a partir de ${lido.validoDe.toLocaleDateString('pt-BR')}.`, 422);
    if (lido.cnpj && lido.cnpj.slice(0, 8) !== config.cnpj.slice(0, 8)) {
      throw new AppError('Este certificado é de outro CNPJ. Use o certificado A1 da empresa configurada.', 422);
    }

    await AppDataSource.transaction(async (manager) => {
      await manager.getRepository(FiscalCertificado).update({ organizacaoId, ativo: true }, { ativo: false });
      await manager.getRepository(FiscalCertificado).save(
        manager.getRepository(FiscalCertificado).create({
          organizacaoId,
          pfxCifrado: cifrar(pfx.toString('base64'), segredoFiscal()),
          senhaCifrada: cifrar(senha, segredoFiscal()),
          titular: lido.titular.slice(0, 200),
          cnpj: lido.cnpj,
          validoDe: lido.validoDe,
          validoAte: lido.validoAte,
          ativo: true,
          enviadoPor: autor.nome,
        }),
      );
    });
    await AuditoriaService.registrar(organizacaoId, autor, 'fiscal.certificado_enviado', `Certificado digital do Monitor Fiscal substituído (válido até ${lido.validoAte.toLocaleDateString('pt-BR')}).`);
    return this.statusCertificado(organizacaoId);
  }

  static async removerCertificado(organizacaoId: string, autor: AutorFiscal) {
    await certificados().update({ organizacaoId, ativo: true }, { ativo: false });
    const config = await this.obterOuCriar(organizacaoId);
    if (config.consultaAtiva) {
      config.consultaAtiva = false;
      await configs().save(config);
    }
    await AuditoriaService.registrar(organizacaoId, autor, 'fiscal.certificado_removido', 'Certificado digital do Monitor Fiscal removido; consulta desligada.');
  }

  /** Material para o TLS de cliente. Só o servidor chega aqui. */
  static async carregarMaterial(organizacaoId: string): Promise<{ certPem: string; keyPem: string; validoAte: Date }> {
    const cert = await this.certificadoAtivo(organizacaoId);
    if (!cert) throw new AppError('Nenhum certificado digital cadastrado.', 409);
    if (cert.validoAte.getTime() < Date.now()) throw new AppError('O certificado digital está vencido. Envie um novo.', 409);
    try {
      const lido = lerPfx(Buffer.from(decifrar(cert.pfxCifrado, segredoFiscal()), 'base64'), decifrar(cert.senhaCifrada, segredoFiscal()));
      return { certPem: lido.certPem, keyPem: lido.keyPem, validoAte: cert.validoAte };
    } catch {
      // Normalmente = FISCAL_CHAVE/JWT_SECRET mudou depois do envio. Não detalhamos mais que isso.
      throw new AppError('Não consegui abrir o certificado guardado (a chave de cifra do servidor mudou?). Envie o certificado de novo.', 409);
    }
  }
}
