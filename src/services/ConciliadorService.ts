import { AppDataSource } from '../config/data-source';
import { logger } from '../config/logger';
import { ChaveConciliador, ConciliadorArquivo, ConciliadorSessao } from '../models/Conciliador';
import { AppError } from '../utils/AppError';

/** O estado salvo pode ser grande (milhares de vendas lidas); acima disto a tela cai para o armazenamento do navegador. */
export const LIMITE_SESSAO_BYTES = 10 * 1024 * 1024;
export const LIMITE_ARQUIVO_BYTES = 25 * 1024 * 1024;

const sessoes = () => AppDataSource.getRepository(ConciliadorSessao);
const arquivos = () => AppDataSource.getRepository(ConciliadorArquivo);

export class ConciliadorService {
  // ------------------------------------------------------------------ sessão

  /** O estado de trabalho da organização, ou null se ainda não há. */
  static async obterSessao(organizacaoId: string) {
    const s = await sessoes().findOne({ where: { organizacaoId } });
    if (!s) return null;
    return { dados: s.dados, atualizadoEm: s.atualizadoEm.toISOString(), atualizadoPorNome: s.atualizadoPorNome };
  }

  /**
   * Só a marca da versão salva (quando e por quem), sem baixar os relatórios: a tela consulta isto de tempos em
   * tempos para saber se outro aparelho salvou algo novo.
   */
  static async marcaDaSessao(organizacaoId: string) {
    const s = await sessoes().findOne({ where: { organizacaoId }, select: ['id', 'atualizadoEm', 'atualizadoPorNome'] });
    return s ? { atualizadoEm: s.atualizadoEm.toISOString(), atualizadoPorNome: s.atualizadoPorNome } : null;
  }

  /**
   * Grava o estado. `baseadoEm` é a marca da versão que a tela carregou (ou da última que ela mesma salvou): se
   * outro aparelho gravou depois, devolve 409 em vez de sobrescrever em silêncio — a menos que `forcar` venha ligado.
   */
  static async salvarSessao(organizacaoId: string, autorNome: string, dados: Record<string, unknown>, baseadoEm: string | null, forcar: boolean) {
    const tamanho = Buffer.byteLength(JSON.stringify(dados));
    if (tamanho > LIMITE_SESSAO_BYTES) {
      throw new AppError(`Os relatórios lidos passam do limite de ${LIMITE_SESSAO_BYTES / 1024 / 1024} MB para salvar no banco.`, 413);
    }

    const existente = await sessoes().findOne({ where: { organizacaoId } });
    if (existente && !forcar && existente.atualizadoEm.toISOString() !== baseadoEm) {
      throw new AppError('Outro aparelho salvou uma versão mais nova do conciliador.', 409, {
        atualizadoEm: existente.atualizadoEm.toISOString(),
        atualizadoPorNome: existente.atualizadoPorNome,
      });
    }

    const agora = new Date();
    const sessao = existente ?? sessoes().create({ organizacaoId });
    sessao.dados = dados;
    sessao.tamanhoBytes = tamanho;
    sessao.atualizadoPorNome = autorNome;
    sessao.atualizadoEm = agora;
    try {
      await sessoes().save(sessao);
    } catch (erro) {
      // Dois aparelhos criaram a primeira sessão ao mesmo tempo: o segundo bate na unicidade — é um conflito, não um bug.
      const atual = await sessoes().findOne({ where: { organizacaoId } });
      if (!existente && atual) throw new AppError('Outro aparelho salvou uma versão mais nova do conciliador.', 409, { atualizadoEm: atual.atualizadoEm.toISOString(), atualizadoPorNome: atual.atualizadoPorNome });
      throw erro;
    }
    logger.info('Sessão do conciliador salva', { organizacaoId, tamanho });
    return { atualizadoEm: agora.toISOString(), atualizadoPorNome: autorNome };
  }

  static async removerSessao(organizacaoId: string) {
    await sessoes().delete({ organizacaoId });
  }

  // ---------------------------------------------------------------- arquivos

  /** O que há guardado (sem o conteúdo). */
  static async listarArquivos(organizacaoId: string) {
    const lista = await arquivos().find({ where: { organizacaoId }, select: ['id', 'chave', 'nome', 'tipoConteudo', 'tamanho', 'enviadoPorNome', 'enviadoEm'], order: { chave: 'ASC' } });
    return lista.map((a) => ({ chave: a.chave, nome: a.nome, tamanho: a.tamanho, enviadoPorNome: a.enviadoPorNome, enviadoEm: a.enviadoEm.toISOString() }));
  }

  /** Guarda o arquivo original daquela fonte, substituindo o anterior. */
  static async guardarArquivo(organizacaoId: string, autorNome: string, chave: ChaveConciliador, nome: string, tipoConteudo: string, conteudo: Buffer) {
    if (!conteudo.length) throw new AppError('O arquivo está vazio.', 422);
    if (conteudo.length > LIMITE_ARQUIVO_BYTES) throw new AppError(`O arquivo passa do limite de ${LIMITE_ARQUIVO_BYTES / 1024 / 1024} MB.`, 413);

    const existente = await arquivos().findOne({ where: { organizacaoId, chave }, select: ['id'] });
    const arquivo = existente ? arquivos().create({ id: existente.id }) : arquivos().create({ organizacaoId, chave });
    Object.assign(arquivo, { organizacaoId, chave, nome, tipoConteudo, tamanho: conteudo.length, conteudo, enviadoPorNome: autorNome, enviadoEm: new Date() });
    await arquivos().save(arquivo);
    logger.info('Arquivo do conciliador guardado', { organizacaoId, chave, tamanho: conteudo.length });
    return { chave, nome, tamanho: conteudo.length };
  }

  static async baixarArquivo(organizacaoId: string, chave: ChaveConciliador) {
    const a = await arquivos().findOne({ where: { organizacaoId, chave } });
    if (!a) throw AppError.notFound('Arquivo do conciliador', chave);
    return { nome: a.nome, tipoConteudo: a.tipoConteudo, conteudo: a.conteudo };
  }

  /** `chave` omitida = apaga todos os arquivos da organização. */
  static async removerArquivos(organizacaoId: string, chave?: ChaveConciliador) {
    await arquivos().delete(chave ? { organizacaoId, chave } : { organizacaoId });
  }
}
