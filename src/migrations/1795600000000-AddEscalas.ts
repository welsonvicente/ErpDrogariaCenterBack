import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Gerador de escalas: configuração da loja, perfil de escala dos colaboradores (ligado ao `usuarios`),
 * modelos de turno, escalas com seus turnos, histórico/versões, trocas e notificações.
 * Independente do módulo Folgas (que não é tocado).
 */
export class AddEscalas1795600000000 implements MigrationInterface {
    name = 'AddEscalas1795600000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "escala_config" ("organizacao_id" uuid NOT NULL, "config" jsonb NOT NULL, "atualizado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_escala_config" PRIMARY KEY ("organizacao_id"))`);

        await queryRunner.query(`CREATE TABLE "escala_colaboradores" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "usuario_id" uuid NOT NULL, "cargo" character varying(60) NOT NULL DEFAULT 'Balconista', "setor_principal" character varying(20) NOT NULL DEFAULT 'BALCAO', "setores_extras" jsonb NOT NULL DEFAULT '[]', "modelo" character varying(20) NOT NULL DEFAULT 'SEIS_UM', "carga_semanal_min" integer NOT NULL DEFAULT '2640', "dias_trabalho_semana" integer, "horario_habitual" jsonb, "horario_fixo" boolean NOT NULL DEFAULT false, "intervalo_min" integer, "dias_folga" jsonb NOT NULL DEFAULT '[]', "pode_substituir_entrega" boolean NOT NULL DEFAULT false, "substituto_ativo" boolean NOT NULL DEFAULT false, "ativo" boolean NOT NULL DEFAULT true, "observacoes" text, "criado_em" TIMESTAMP NOT NULL DEFAULT now(), "atualizado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "uk_escala_colaborador_usuario" UNIQUE ("organizacao_id", "usuario_id"), CONSTRAINT "PK_escala_colaboradores" PRIMARY KEY ("id"))`);

        await queryRunner.query(`CREATE TABLE "escala_modelos_turno" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "nome" character varying(60) NOT NULL, "inicio" character varying(5) NOT NULL, "fim" character varying(5) NOT NULL, "intervalo_min" integer NOT NULL DEFAULT '60', "dias" jsonb NOT NULL DEFAULT '[]', "ativo" boolean NOT NULL DEFAULT true, CONSTRAINT "PK_escala_modelos_turno" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_escala_modelos_turno_org" ON "escala_modelos_turno" ("organizacao_id")`);

        await queryRunner.query(`CREATE TABLE "escalas" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "nome" character varying(120) NOT NULL, "tipo" character varying(20) NOT NULL DEFAULT 'SEMANAL', "data_inicio" date NOT NULL, "data_fim" date NOT NULL, "status" character varying(20) NOT NULL DEFAULT 'RASCUNHO', "versao" integer NOT NULL DEFAULT '1', "simulacao" boolean NOT NULL DEFAULT false, "criado_por_nome" character varying(160), "aprovada_em" TIMESTAMP WITH TIME ZONE, "aprovada_por_nome" character varying(160), "publicada_em" TIMESTAMP WITH TIME ZONE, "publicada_por_nome" character varying(160), "publicada_com_conflitos" boolean NOT NULL DEFAULT false, "criado_em" TIMESTAMP NOT NULL DEFAULT now(), "atualizado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_escalas" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_escalas_org" ON "escalas" ("organizacao_id")`);

        await queryRunner.query(`CREATE TABLE "escala_turnos" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "escala_id" uuid NOT NULL, "usuario_id" uuid NOT NULL, "data" date NOT NULL, "tipo" character varying(10) NOT NULL DEFAULT 'TRABALHO', "inicio" character varying(5), "fim" character varying(5), "intervalo_inicio" character varying(5), "intervalo_fim" character varying(5), "setor" character varying(20), "funcao" character varying(20), "cobrindo_usuario_id" uuid, "reforco" boolean NOT NULL DEFAULT false, "modelo_nome" character varying(60), "origem" character varying(10) NOT NULL DEFAULT 'AUTO', "observacao" character varying(300), CONSTRAINT "uk_escala_turno_pessoa_dia" UNIQUE ("escala_id", "usuario_id", "data"), CONSTRAINT "PK_escala_turnos" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_escala_turnos_escala_data" ON "escala_turnos" ("escala_id", "data")`);
        await queryRunner.query(`CREATE INDEX "IDX_escala_turnos_usuario_data" ON "escala_turnos" ("usuario_id", "data")`);

        await queryRunner.query(`CREATE TABLE "escala_historico" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "escala_id" uuid NOT NULL, "versao" integer NOT NULL, "acao" character varying(40) NOT NULL, "usuario_alvo_id" uuid, "data" date, "antes" jsonb, "depois" jsonb, "motivo" text, "autor_nome" character varying(160) NOT NULL, "criado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_escala_historico" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_escala_historico_escala" ON "escala_historico" ("escala_id")`);

        await queryRunner.query(`CREATE TABLE "escala_versoes" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "escala_id" uuid NOT NULL, "versao" integer NOT NULL, "motivo" text, "autor_nome" character varying(160) NOT NULL, "turnos" jsonb NOT NULL, "conflitos" jsonb, "criado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "uk_escala_versao" UNIQUE ("escala_id", "versao"), CONSTRAINT "PK_escala_versoes" PRIMARY KEY ("id"))`);

        await queryRunner.query(`CREATE TABLE "escala_trocas" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "escala_id" uuid, "tipo" character varying(20) NOT NULL, "status" character varying(24) NOT NULL DEFAULT 'AGUARDANDO_APROVACAO', "solicitante_id" uuid NOT NULL, "destinatario_id" uuid, "data_origem" date NOT NULL, "data_destino" date, "inicio_desejado" character varying(5), "fim_desejado" character varying(5), "motivo" text, "resposta_colega" character varying(20), "decidido_por_nome" character varying(160), "decidido_em" TIMESTAMP WITH TIME ZONE, "decisao_motivo" text, "conflitos" jsonb, "criado_em" TIMESTAMP NOT NULL DEFAULT now(), "atualizado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_escala_trocas" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_escala_trocas_org" ON "escala_trocas" ("organizacao_id")`);

        await queryRunner.query(`CREATE TABLE "escala_notificacoes" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "usuario_id" uuid NOT NULL, "tipo" character varying(40) NOT NULL, "titulo" character varying(160) NOT NULL, "mensagem" text, "lida" boolean NOT NULL DEFAULT false, "criado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_escala_notificacoes" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_escala_notificacoes_usuario" ON "escala_notificacoes" ("usuario_id")`);

        for (const tabela of ['escala_config', 'escala_colaboradores', 'escala_modelos_turno', 'escalas', 'escala_turnos', 'escala_historico', 'escala_versoes', 'escala_trocas', 'escala_notificacoes']) {
            await queryRunner.query(`ALTER TABLE "${tabela}" ADD CONSTRAINT "FK_${tabela}_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);
        }
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" ADD CONSTRAINT "FK_escala_colab_usuario" FOREIGN KEY ("usuario_id") REFERENCES "usuarios"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "escala_turnos" ADD CONSTRAINT "FK_escala_turnos_escala" FOREIGN KEY ("escala_id") REFERENCES "escalas"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "escala_turnos" ADD CONSTRAINT "FK_escala_turnos_usuario" FOREIGN KEY ("usuario_id") REFERENCES "usuarios"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "escala_historico" ADD CONSTRAINT "FK_escala_historico_escala" FOREIGN KEY ("escala_id") REFERENCES "escalas"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "escala_versoes" ADD CONSTRAINT "FK_escala_versoes_escala" FOREIGN KEY ("escala_id") REFERENCES "escalas"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "escala_trocas" ADD CONSTRAINT "FK_escala_trocas_solicitante" FOREIGN KEY ("solicitante_id") REFERENCES "usuarios"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "escala_notificacoes" ADD CONSTRAINT "FK_escala_notificacoes_usuario" FOREIGN KEY ("usuario_id") REFERENCES "usuarios"("id") ON DELETE CASCADE`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "escala_notificacoes"`);
        await queryRunner.query(`DROP TABLE "escala_trocas"`);
        await queryRunner.query(`DROP TABLE "escala_versoes"`);
        await queryRunner.query(`DROP TABLE "escala_historico"`);
        await queryRunner.query(`DROP TABLE "escala_turnos"`);
        await queryRunner.query(`DROP TABLE "escalas"`);
        await queryRunner.query(`DROP TABLE "escala_modelos_turno"`);
        await queryRunner.query(`DROP TABLE "escala_colaboradores"`);
        await queryRunner.query(`DROP TABLE "escala_config"`);
    }

}
