import { AppDataSource } from '../../config/data-source';

/**
 * Limpa todas as tabelas de dado (nunca a tabela `migrations` do TypeORM) —
 * chamar no início de cada `describe` que precisa de um banco vazio.
 * `CASCADE` cuida da ordem das foreign keys sozinho.
 */
export async function resetDb() {
  await AppDataSource.query(`
    TRUNCATE TABLE
      despesas,
      categorias,
      usuarios,
      armazenamento_app,
      registros_auditoria,
      arquivos_importados,
      arquivos_cartaz,
      projetos_cartaz,
      campanhas_cartaz,
      preferencias_cartaz,
      estoque_produtos,
      estoque_importacoes,
      estoque_historico,
      estoque_config,
      criticas_pedido,
      trier_conexoes,
      paggpix_conexoes,
      cielo_extc_conexoes,
      fiscal_manifestacoes,
      fiscal_envios_lote,
      fiscal_emails,
      fiscal_consultas,
      fiscal_eventos,
      fiscal_notas,
      fiscal_certificados,
      fiscal_configuracoes,
      conciliador_arquivos,
      conciliador_sessoes,
      escala_ausencias,
      escala_notificacoes,
      escala_trocas,
      escala_versoes,
      escala_historico,
      escala_turnos,
      escalas,
      escala_modelos_turno,
      escala_colaboradores,
      escala_config,
      ponto_registros,
      ponto_desafios,
      ponto_terminais,
      ponto_biometrias,
      ponto_colaboradores,
      ponto_config,
      organizacoes
    RESTART IDENTITY CASCADE
  `);
}
