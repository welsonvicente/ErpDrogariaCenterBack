import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { env, isProduction, isTest } from './env';
import { ArmazenamentoApp } from '../models/ArmazenamentoApp';
import { ArquivoCartaz } from '../models/ArquivoCartaz';
import { ArquivoImportado } from '../models/ArquivoImportado';
import { Categoria } from '../models/Categoria';
import { ConciliadorArquivo, ConciliadorSessao } from '../models/Conciliador';
import { CriticaPedido } from '../models/CriticaPedido';
import { PontoBiometria, PontoColaborador, PontoConfig, PontoDesafio, PontoRegistro, PontoTerminal } from '../models/Ponto';
import { Despesa } from '../models/Despesa';
import { Escala, EscalaAusencia, EscalaColaborador, EscalaConfig, EscalaHistorico, EscalaModeloTurno, EscalaNotificacao, EscalaTroca, EscalaTurno, EscalaVersao } from '../models/Escala';
import { EstoqueConfig } from '../models/EstoqueConfig';
import { TrierConexao } from '../models/TrierConexao';
import { PaggpixConexao } from '../models/PaggpixConexao';
import { CieloExtcConexao } from '../models/CieloExtcConexao';
import { EstoqueHistorico } from '../models/EstoqueHistorico';
import { EstoqueImportacao } from '../models/EstoqueImportacao';
import { EstoqueProduto } from '../models/EstoqueProduto';
import { FiscalCertificado, FiscalConfiguracao, FiscalConsulta, FiscalEmail, FiscalEnvioLote, FiscalEvento, FiscalManifestacao, FiscalNota } from '../models/Fiscal';
import { Organizacao } from '../models/Organizacao';
import { PreferenciaCartaz } from '../models/PreferenciaCartaz';
import { ProjetoCartaz } from '../models/ProjetoCartaz';
import { CampanhaCartaz } from '../models/CampanhaCartaz';
import { RegistroAuditoria } from '../models/RegistroAuditoria';
import { Usuario } from '../models/Usuario';

/**
 * Fonte de dados única do TypeORM, usada tanto pela aplicação (server.ts)
 * quanto pela CLI de migrations (npm run migration:*).
 *
 * `synchronize` fica sempre false: em um ERP, alterações de schema devem
 * passar por migrations versionadas, nunca ser aplicadas "magicamente" ao
 * subir o servidor (isso evita perda de dados em produção).
 */
export const AppDataSource = new DataSource({
  type: 'postgres',
  host: env.db.host,
  port: env.db.port,
  username: env.db.username,
  password: env.db.password,
  database: env.db.database,
  synchronize: false,
  // Em teste, alguns cenários exercitam de propósito um caminho de erro
  // esperado (ex.: violação de unique numa corrida de concorrência) — sem
  // silenciar aqui, a saída dos testes fica cheia de "erros" que na
  // verdade são o comportamento correto sendo testado.
  logging: isTest ? false : isProduction ? ['error', 'warn'] : ['error', 'warn', 'schema'],
  entities: [Organizacao, Usuario, Categoria, Despesa, ArmazenamentoApp, RegistroAuditoria, ArquivoImportado, ProjetoCartaz, CampanhaCartaz, ArquivoCartaz, PreferenciaCartaz, EstoqueProduto, EstoqueImportacao, EstoqueHistorico, EstoqueConfig, CriticaPedido, PontoConfig, PontoColaborador, PontoBiometria, PontoTerminal, PontoDesafio, PontoRegistro, ConciliadorSessao, ConciliadorArquivo, EscalaConfig, EscalaColaborador, EscalaModeloTurno, Escala, EscalaTurno, EscalaHistorico, EscalaVersao, EscalaTroca, EscalaNotificacao, EscalaAusencia, TrierConexao, FiscalConfiguracao, FiscalCertificado, FiscalNota, FiscalEvento, FiscalConsulta, FiscalEmail, FiscalEnvioLote, FiscalManifestacao, PaggpixConexao, CieloExtcConexao],
  migrations: [__dirname + '/../migrations/*.{ts,js}'],
});
