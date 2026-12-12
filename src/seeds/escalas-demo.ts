import 'reflect-metadata';
import bcrypt from 'bcryptjs';
import { AppDataSource } from '../config/data-source';
import { env } from '../config/env';
import { Organizacao } from '../models/Organizacao';
import { PerfilUsuario, Usuario } from '../models/Usuario';
import { EscalaCadastroService } from '../services/EscalaCadastroService';
import { EscalaService } from '../services/EscalaService';
import { segundaDaSemana, somarDias } from '../utils/escalas/tempo';

/**
 * Dados de TESTE do gerador de escalas, só para o banco local: uma equipe fictícia (7 balconistas, sendo
 * uma "substituta de entregas", e 2 entregadores) e as escalas das duas próximas semanas — a primeira
 * publicada e a segunda em rascunho. Nomes inventados de propósito: a equipe real é cadastrada pela tela.
 *
 * Uso (na pasta backend):
 *   npx ts-node -r tsconfig-paths/register src/seeds/escalas-demo.ts <slug-da-organizacao> [--sem-escalas]
 *
 * Os colaboradores de teste entram com código ET01…ET09 e PIN 1234 (área "Minha escala"). Rodar de novo
 * não duplica ninguém.
 */
const EQUIPE = [
  { codigo: 'ET01', nome: 'Balcão Teste 1', icone: '🧑‍⚕️', setor: 'BALCAO' },
  { codigo: 'ET02', nome: 'Balcão Teste 2', icone: '👩‍⚕️', setor: 'BALCAO' },
  { codigo: 'ET03', nome: 'Balcão Teste 3', icone: '🧑‍⚕️', setor: 'BALCAO' },
  { codigo: 'ET04', nome: 'Balcão Teste 4', icone: '👩‍⚕️', setor: 'BALCAO' },
  { codigo: 'ET05', nome: 'Balcão Teste 5', icone: '🧑‍⚕️', setor: 'BALCAO' },
  { codigo: 'ET06', nome: 'Balcão Teste 6', icone: '👩‍⚕️', setor: 'BALCAO' },
  { codigo: 'ET07', nome: 'Substituto Teste', icone: '🧑‍⚕️', setor: 'BALCAO', substituto: true },
  { codigo: 'ET08', nome: 'Entregador Teste 1', icone: '🛵', setor: 'ENTREGAS' },
  { codigo: 'ET09', nome: 'Entregador Teste 2', icone: '🛵', setor: 'ENTREGAS' },
] as const;

async function main() {
  const host = String(env.db.host);
  if (process.env.NODE_ENV === 'production' || !['localhost', '127.0.0.1', '::1'].includes(host)) {
    throw new Error(`Só roda no banco local (host atual: ${host}).`);
  }
  const slug = process.argv[2];
  if (!slug || slug.startsWith('--')) throw new Error('Informe o slug da organização. Ex.: ... escalas-demo.ts drogariacenter');
  await AppDataSource.initialize();
  try {
    const org = await AppDataSource.getRepository(Organizacao).findOne({ where: { slug } });
    if (!org) throw new Error(`Organização "${slug}" não encontrada.`);
    const gerente = await AppDataSource.getRepository(Usuario).findOne({ where: { organizacaoId: org.id, perfil: PerfilUsuario.ADMIN, ativo: true } });
    if (!gerente) throw new Error('A organização não tem um ADMIN ativo.');
    const autor = { id: gerente.id, nome: gerente.nome, email: gerente.email };

    await EscalaCadastroService.obterConfig(org.id); // cria regras e modelos de turno padrão, se ainda não existirem
    const pinHash = await bcrypt.hash('1234', 10);
    for (const p of EQUIPE) {
      const repo = AppDataSource.getRepository(Usuario);
      let usuario = await repo.findOne({ where: { organizacaoId: org.id, codigo: p.codigo } });
      if (!usuario) usuario = await repo.save(repo.create({ organizacaoId: org.id, nome: p.nome, codigo: p.codigo, pinHash, icone: p.icone, perfil: PerfilUsuario.FUNCIONARIO, ativo: true }));
      const entrega = p.setor === 'ENTREGAS';
      const substituto = 'substituto' in p && p.substituto === true;
      await EscalaCadastroService.salvarColaborador(
        org.id,
        usuario.id,
        {
          cargo: entrega ? 'Entregador' : 'Balconista',
          setorPrincipal: p.setor,
          setoresExtras: entrega ? [] : ['WHATSAPP'],
          modelo: entrega ? 'CINCO_DOIS' : 'SEIS_UM',
          cargaSemanalMin: 44 * 60,
          diasTrabalhoSemana: null,
          horarioHabitual: null,
          horarioFixo: false,
          intervaloMin: null,
          diasFolga: [],
          podeSubstituirEntrega: substituto,
          substitutoAtivo: substituto,
          substitutoImediato: false,
          horarioLivreDomingo: false,
          dataAdmissao: null,
          vinculo: null,
          trabalhaDomingo: true,
          trabalhaFeriado: true,
          indisponibilidades: [],
          intervaloInicioFixo: null,
          ativo: true,
          observacoes: 'Dado de teste (seed).',
          status: 'ATIVO',
          recado: null,
        },
        autor,
      );
    }
    console.log(`Equipe de teste pronta em "${org.nome}" (${EQUIPE.length} pessoas; código ET01… e PIN 1234).`);

    if (!process.argv.includes('--sem-escalas')) {
      const proximaSegunda = somarDias(segundaDaSemana(new Date().toISOString().slice(0, 10)), 7);
      const primeira = await EscalaService.gerar(org.id, { tipo: 'SEMANAL', dataInicio: proximaSegunda, dataFim: somarDias(proximaSegunda, 6), nome: 'Escala de teste (publicada)', simulacao: false }, autor);
      await EscalaService.publicar(org.id, primeira.escala.id, { confirmarConflitos: true, motivo: 'Dado de teste' }, autor);
      await EscalaService.gerar(org.id, { tipo: 'SEMANAL', dataInicio: somarDias(proximaSegunda, 7), dataFim: somarDias(proximaSegunda, 13), nome: 'Escala de teste (rascunho)', simulacao: false }, autor);
      console.log('Escalas de teste criadas: a da próxima semana publicada e a seguinte em rascunho.');
    }
  } finally {
    await AppDataSource.destroy();
  }
}

main().catch((erro) => {
  console.error(erro instanceof Error ? erro.message : erro);
  process.exit(1);
});
