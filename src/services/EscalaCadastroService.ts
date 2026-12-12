import { AppDataSource } from '../config/data-source';
import { ColaboradorEscalaDTO, ConfigEscalaDTO, ModeloTurnoDTO } from '../dtos/escala.dto';
import { EscalaColaborador, EscalaConfig, EscalaModeloTurno } from '../models/Escala';
import { Usuario } from '../models/Usuario';
import { AppError } from '../utils/AppError';
import { configPadrao, MODELOS_TURNO_PADRAO } from '../utils/escalas/configPadrao';
import { ConfigEscala, ModeloTurno, PerfilColaborador, ROTULO_SETOR_CURTO, Setor } from '../utils/escalas/tipos';
import { comCargaDoCincoDois } from '../utils/escalas/modelos';
import { AuditoriaService } from './AuditoriaService';
import { EscalaNotificacaoService } from './EscalaNotificacaoService';

export interface AutorEscala {
  id: string;
  nome: string;
  email: string | null;
}

const repoConfig = () => AppDataSource.getRepository(EscalaConfig);
const repoColab = () => AppDataSource.getRepository(EscalaColaborador);
const repoModelo = () => AppDataSource.getRepository(EscalaModeloTurno);
const repoUsuario = () => AppDataSource.getRepository(Usuario);

export function modeloParaUtil(m: EscalaModeloTurno): ModeloTurno {
  return { id: m.id, nome: m.nome, inicio: m.inicio, fim: m.fim, intervaloMin: m.intervaloMin, dias: m.dias, ativo: m.ativo };
}

export function perfilParaUtil(c: EscalaColaborador, usuario: Pick<Usuario, 'nome' | 'ativo'>): PerfilColaborador {
  return {
    usuarioId: c.usuarioId,
    nome: usuario.nome,
    cargo: c.cargo,
    setorPrincipal: c.setorPrincipal,
    setoresExtras: c.setoresExtras,
    modelo: c.modelo,
    cargaSemanalMin: c.cargaSemanalMin,
    diasTrabalhoSemana: c.diasTrabalhoSemana,
    horarioHabitual: c.horarioHabitual,
    horarioFixo: c.horarioFixo,
    intervaloMin: c.intervaloMin,
    diasFolga: c.diasFolga,
    podeSubstituirEntrega: c.podeSubstituirEntrega,
    substitutoAtivo: c.substitutoAtivo,
    substitutoImediato: c.substitutoImediato && c.podeSubstituirEntrega && c.substitutoAtivo,
    horarioLivreDomingo: c.horarioLivreDomingo,
    dataAdmissao: c.dataAdmissao,
    vinculo: c.vinculo ?? undefined,
    trabalhaDomingo: c.trabalhaDomingo,
    trabalhaFeriado: c.trabalhaFeriado,
    indisponibilidades: c.indisponibilidades ?? [],
    intervaloInicioFixo: c.intervaloInicioFixo,
    // férias, afastamento e atestado tiram a pessoa do gerador e da conferência, como se estivesse inativa
    ativo: c.ativo && usuario.ativo && c.status === 'ATIVO',
  };
}

export class EscalaCadastroService {
  // ----------------------------------------------------------- configuração

  /** A configuração da loja; na primeira consulta cria os padrões (horários, mínimos, reforços, regras) e os modelos de turno. */
  static async obterConfig(organizacaoId: string): Promise<ConfigEscala> {
    const existente = await repoConfig().findOne({ where: { organizacaoId } });
    if (existente) return existente.config;
    try {
      const criada = await repoConfig().save(repoConfig().create({ organizacaoId, config: configPadrao() }));
      if ((await repoModelo().count({ where: { organizacaoId } })) === 0) {
        await repoModelo().save(MODELOS_TURNO_PADRAO.map((m) => repoModelo().create({ organizacaoId, ...m, ativo: true })));
      }
      return criada.config;
    } catch (erro) {
      // duas telas abriram ao mesmo tempo: a outra criou primeiro
      const criada = await repoConfig().findOne({ where: { organizacaoId } });
      if (!criada) throw erro;
      return criada.config;
    }
  }

  static async salvarConfig(organizacaoId: string, dto: ConfigEscalaDTO, autor: AutorEscala): Promise<ConfigEscala> {
    // os dias fechados têm botão próprio (no calendário): salvar as regras não pode apagá-los
    const atual = await this.obterConfig(organizacaoId);
    const config: ConfigEscala = { ...(dto as ConfigEscala), diasFechados: atual.diasFechados ?? [] };
    await repoConfig().save(repoConfig().create({ organizacaoId, config }));
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.config_alterada', 'Regras do gerador de escalas alteradas.');
    return config;
  }

  /** Marca a loja como fechada numa data (se já estava, só atualiza o motivo). */
  static async fecharDia(organizacaoId: string, data: string, motivo: string | null, autor: AutorEscala): Promise<ConfigEscala> {
    const config = await this.obterConfig(organizacaoId);
    const outros = (config.diasFechados ?? []).filter((d) => d.data !== data);
    const nova: ConfigEscala = { ...config, diasFechados: [...outros, { data, motivo: motivo?.trim() || null }].sort((a, b) => a.data.localeCompare(b.data)) };
    await repoConfig().save(repoConfig().create({ organizacaoId, config: nova }));
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.dia_fechado', `Loja fechada em ${data.split('-').reverse().join('/')}${motivo?.trim() ? ` (${motivo.trim()})` : ''}.`);
    return nova;
  }

  /** Volta a abrir a loja numa data fechada antes. */
  static async reabrirDia(organizacaoId: string, data: string, autor: AutorEscala): Promise<ConfigEscala> {
    const config = await this.obterConfig(organizacaoId);
    if (!(config.diasFechados ?? []).some((d) => d.data === data)) throw AppError.notFound('Dia fechado', data);
    const nova: ConfigEscala = { ...config, diasFechados: (config.diasFechados ?? []).filter((d) => d.data !== data) };
    await repoConfig().save(repoConfig().create({ organizacaoId, config: nova }));
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.dia_reaberto', `Loja reaberta em ${data.split('-').reverse().join('/')}.`);
    return nova;
  }

  // ------------------------------------------------------------ colaboradores

  /** Todos os usuários ativos da organização, com o perfil de escala de quem já tem um. */
  static async listarColaboradores(organizacaoId: string) {
    const [usuarios, perfis] = await Promise.all([
      repoUsuario().find({ where: { organizacaoId, ativo: true }, order: { nome: 'ASC' } }),
      repoColab().find({ where: { organizacaoId } }),
    ]);
    const porUsuario = new Map(perfis.map((p) => [p.usuarioId, p]));
    return usuarios.map((u) => {
      const p = porUsuario.get(u.id);
      return {
        usuarioId: u.id,
        nome: u.nome,
        icone: u.icone,
        perfilAcesso: u.perfil,
        codigo: u.codigo,
        escala: p
          ? {
              cargo: p.cargo,
              setorPrincipal: p.setorPrincipal,
              setoresExtras: p.setoresExtras,
              modelo: p.modelo,
              cargaSemanalMin: p.cargaSemanalMin,
              diasTrabalhoSemana: p.diasTrabalhoSemana,
              horarioHabitual: p.horarioHabitual,
              horarioFixo: p.horarioFixo,
              intervaloMin: p.intervaloMin,
              diasFolga: p.diasFolga,
              podeSubstituirEntrega: p.podeSubstituirEntrega,
              substitutoAtivo: p.substitutoAtivo,
              substitutoImediato: p.substitutoImediato,
              horarioLivreDomingo: p.horarioLivreDomingo,
              dataAdmissao: p.dataAdmissao,
              vinculo: p.vinculo,
              trabalhaDomingo: p.trabalhaDomingo,
              trabalhaFeriado: p.trabalhaFeriado,
              indisponibilidades: p.indisponibilidades ?? [],
              intervaloInicioFixo: p.intervaloInicioFixo,
              ativo: p.ativo,
              observacoes: p.observacoes,
              status: p.status,
              recado: p.recado,
              recadoEm: p.recadoEm,
            }
          : null,
      };
    });
  }

  static async salvarColaborador(organizacaoId: string, usuarioId: string, dto: ColaboradorEscalaDTO, autor: AutorEscala) {
    const usuario = await repoUsuario().findOne({ where: { id: usuarioId, organizacaoId } });
    if (!usuario) throw AppError.notFound('Usuário', usuarioId);
    if (dto.substitutoAtivo && !dto.podeSubstituirEntrega) {
      throw new AppError('Para ligar a cobertura de Entregas, marque antes que a pessoa pode substituir entregador.', 400);
    }
    if (dto.substitutoImediato && !(dto.podeSubstituirEntrega && dto.substitutoAtivo)) {
      throw new AppError('O substituto imediato precisa poder substituir entregador, com a cobertura de Entregas ligada.', 400);
    }
    const existente = await repoColab().findOne({ where: { organizacaoId, usuarioId } });
    // só existe um substituto imediato por loja: quem assume o posto tira a marca dos outros
    if (dto.substitutoImediato) await repoColab().update({ organizacaoId, substitutoImediato: true }, { substitutoImediato: false });
    const recado = dto.recado?.trim() || null;
    const recadoMudou = recado !== (existente?.recado ?? null);
    const salvo = await repoColab().save(repoColab().create({ ...(existente ?? {}), organizacaoId, usuarioId, ...dto, recado, recadoEm: recadoMudou ? (recado ? new Date() : null) : (existente?.recadoEm ?? null) }));
    if (recado && recadoMudou) await EscalaNotificacaoService.notificar(organizacaoId, [usuarioId], 'RECADO', 'Recado do gerente sobre a sua escala', recado);
    await AuditoriaService.registrar(organizacaoId, autor, existente ? 'escala.colaborador_alterado' : 'escala.colaborador_incluido', `${usuario.nome}: ${dto.cargo}, ${dto.modelo}, setor ${dto.setorPrincipal}.`);
    return salvo;
  }

  /** Funções (setores) que a pessoa pode exercer, a principal primeiro. */
  static funcoesDe(c: Pick<EscalaColaborador, 'setorPrincipal' | 'setoresExtras' | 'podeSubstituirEntrega' | 'substitutoAtivo'>): Setor[] {
    const lista: Setor[] = [c.setorPrincipal, ...c.setoresExtras.filter((s) => s !== c.setorPrincipal)];
    if (c.podeSubstituirEntrega && c.substitutoAtivo && !lista.includes('ENTREGAS')) lista.push('ENTREGAS');
    return lista;
  }

  /** Tira uma função do cadastro da pessoa ("sempre"). Se era a principal, a próxima função assume o lugar. */
  static async removerFuncao(organizacaoId: string, usuarioId: string, setor: Setor, autor: AutorEscala) {
    const c = await repoColab().findOne({ where: { organizacaoId, usuarioId } });
    if (!c) throw AppError.notFound('Colaborador na escala', usuarioId);
    const usuario = await repoUsuario().findOne({ where: { id: usuarioId, organizacaoId } });
    const funcoes = this.funcoesDe(c);
    if (!funcoes.includes(setor)) throw new AppError('Essa pessoa não tem essa função no cadastro.', 400);
    if (funcoes.length === 1) throw new AppError('Essa é a única função da pessoa. Para tirá-la das escalas, mude o status ou desmarque “Entra nas escalas” no cadastro.', 400);
    if (setor === c.setorPrincipal) {
      const proxima = funcoes.find((s) => s !== setor)!;
      c.setorPrincipal = proxima;
      c.setoresExtras = c.setoresExtras.filter((s) => s !== proxima && s !== setor);
    } else {
      c.setoresExtras = c.setoresExtras.filter((s) => s !== setor);
    }
    if (setor === 'ENTREGAS') {
      c.substitutoAtivo = false;
      c.substitutoImediato = false;
    }
    await repoColab().save(c);
    await AuditoriaService.registrar(organizacaoId, autor, 'escala.funcao_removida', `${usuario?.nome ?? usuarioId}: função ${ROTULO_SETOR_CURTO[setor]} removida do cadastro.`);
    return c;
  }

  /** Perfis prontos para o gerador: só quem está ativo (no cadastro de usuários e no de escala). */
  static async carregarPerfis(organizacaoId: string, apenasAtivos = true): Promise<PerfilColaborador[]> {
    const { cargaCincoDoisMin } = await this.obterConfig(organizacaoId);
    const perfis = await repoColab().find({ where: { organizacaoId } });
    if (perfis.length === 0) return [];
    const usuarios = await repoUsuario().find({ where: { organizacaoId } });
    const porId = new Map(usuarios.map((u) => [u.id, u]));
    return comCargaDoCincoDois(
      perfis.filter((p) => porId.has(p.usuarioId)).map((p) => perfilParaUtil(p, porId.get(p.usuarioId)!)),
      cargaCincoDoisMin,
    )
      .filter((p) => !apenasAtivos || p.ativo)
      .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
  }

  // ----------------------------------------------------------------- modelos

  static async listarModelos(organizacaoId: string) {
    await this.obterConfig(organizacaoId); // garante os modelos padrão na primeira vez
    return repoModelo().find({ where: { organizacaoId }, order: { nome: 'ASC' } });
  }

  static async carregarModelos(organizacaoId: string): Promise<ModeloTurno[]> {
    return (await repoModelo().find({ where: { organizacaoId } })).map(modeloParaUtil);
  }

  static async criarModelo(organizacaoId: string, dto: ModeloTurnoDTO) {
    return repoModelo().save(repoModelo().create({ organizacaoId, ...dto }));
  }

  static async atualizarModelo(organizacaoId: string, id: string, dto: ModeloTurnoDTO) {
    const modelo = await repoModelo().findOne({ where: { id, organizacaoId } });
    if (!modelo) throw AppError.notFound('Modelo de turno', id);
    return repoModelo().save(Object.assign(modelo, dto));
  }

  static async removerModelo(organizacaoId: string, id: string) {
    const modelo = await repoModelo().findOne({ where: { id, organizacaoId } });
    if (!modelo) throw AppError.notFound('Modelo de turno', id);
    await repoModelo().remove(modelo);
  }
}
