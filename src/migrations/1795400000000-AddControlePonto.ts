import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Controle de ponto (rosto/digital). A tabela de registros é inalterável: um gatilho do banco recusa
 * UPDATE e DELETE — correção é sempre um novo registro (ajuste/cancelamento), nunca edição.
 */
export class AddControlePonto1795400000000 implements MigrationInterface {
    name = 'AddControlePonto1795400000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TYPE "public"."ponto_metodo_enum" AS ENUM('FACIAL', 'DIGITAL')`);
        await queryRunner.query(`CREATE TYPE "public"."ponto_registro_metodo_enum" AS ENUM('FACIAL', 'DIGITAL', 'MANUAL')`);
        await queryRunner.query(`CREATE TYPE "public"."ponto_registro_tipo_enum" AS ENUM('ENTRADA', 'SAIDA_INTERVALO', 'RETORNO_INTERVALO', 'SAIDA', 'CANCELAMENTO')`);
        await queryRunner.query(`CREATE TYPE "public"."ponto_registro_origem_enum" AS ENUM('TERMINAL', 'AJUSTE')`);

        await queryRunner.query(`CREATE TABLE "ponto_config" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "exigir_foto" boolean NOT NULL DEFAULT true, "exigir_prova_de_vida" boolean NOT NULL DEFAULT true, "exigir_local" boolean NOT NULL DEFAULT false, "latitude" double precision, "longitude" double precision, "raio_metros" integer NOT NULL DEFAULT '150', "limite_rosto" numeric(4,2) NOT NULL DEFAULT '0.5', "intervalo_minimo_segundos" integer NOT NULL DEFAULT '60', "fuso_horario" character varying(60) NOT NULL DEFAULT 'America/Recife', "atualizado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_ponto_config" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_ponto_config_org" ON "ponto_config" ("organizacao_id")`);

        await queryRunner.query(`CREATE TABLE "ponto_colaboradores" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "usuario_id" uuid NOT NULL, "metodo" "public"."ponto_metodo_enum" NOT NULL, "ativo" boolean NOT NULL DEFAULT true, "consentimento_em" TIMESTAMP WITH TIME ZONE, "consentimento_por_nome" character varying(160), "criado_em" TIMESTAMP NOT NULL DEFAULT now(), "atualizado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "uk_ponto_colaborador_usuario" UNIQUE ("organizacao_id", "usuario_id"), CONSTRAINT "PK_ponto_colaboradores" PRIMARY KEY ("id"))`);

        await queryRunner.query(`CREATE TABLE "ponto_biometrias" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "usuario_id" uuid NOT NULL, "tipo" "public"."ponto_metodo_enum" NOT NULL, "dados" text NOT NULL, "criado_em" TIMESTAMP NOT NULL DEFAULT now(), "atualizado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_ponto_biometrias" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_ponto_biometrias_usuario" ON "ponto_biometrias" ("organizacao_id", "usuario_id")`);

        await queryRunner.query(`CREATE TABLE "ponto_terminais" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "nome" character varying(80) NOT NULL, "token_hash" character varying(64) NOT NULL, "ativo" boolean NOT NULL DEFAULT true, "criado_por_nome" character varying(160), "ultimo_uso_em" TIMESTAMP WITH TIME ZONE, "criado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_ponto_terminais" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_ponto_terminais_org" ON "ponto_terminais" ("organizacao_id")`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_ponto_terminais_token" ON "ponto_terminais" ("token_hash")`);

        await queryRunner.query(`CREATE TABLE "ponto_desafios" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "usuario_id" uuid NOT NULL, "terminal_id" uuid, "finalidade" character varying(30) NOT NULL, "desafio" text NOT NULL, "prova" character varying(20), "expira_em" TIMESTAMP WITH TIME ZONE NOT NULL, "usado_em" TIMESTAMP WITH TIME ZONE, "criado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_ponto_desafios" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_ponto_desafios_org" ON "ponto_desafios" ("organizacao_id")`);

        await queryRunner.query(`CREATE TABLE "ponto_registros" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "nsr" integer NOT NULL, "usuario_id" uuid NOT NULL, "usuario_nome" character varying(120) NOT NULL, "tipo" "public"."ponto_registro_tipo_enum" NOT NULL, "registrado_em" TIMESTAMP WITH TIME ZONE NOT NULL, "origem" "public"."ponto_registro_origem_enum" NOT NULL, "metodo" "public"."ponto_registro_metodo_enum" NOT NULL, "terminal_id" uuid, "distancia" numeric(5,3), "latitude" double precision, "longitude" double precision, "precisao_metros" integer, "foto" bytea, "justificativa" text, "criado_por_nome" character varying(160), "cancela_registro_id" uuid, "criado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "uk_ponto_registro_nsr" UNIQUE ("organizacao_id", "nsr"), CONSTRAINT "PK_ponto_registros" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_ponto_registros_usuario_data" ON "ponto_registros" ("organizacao_id", "usuario_id", "registrado_em")`);

        await queryRunner.query(`ALTER TABLE "ponto_config" ADD CONSTRAINT "FK_ponto_config_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "ponto_colaboradores" ADD CONSTRAINT "FK_ponto_colab_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "ponto_colaboradores" ADD CONSTRAINT "FK_ponto_colab_usuario" FOREIGN KEY ("usuario_id") REFERENCES "usuarios"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "ponto_biometrias" ADD CONSTRAINT "FK_ponto_bio_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "ponto_biometrias" ADD CONSTRAINT "FK_ponto_bio_usuario" FOREIGN KEY ("usuario_id") REFERENCES "usuarios"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "ponto_terminais" ADD CONSTRAINT "FK_ponto_term_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "ponto_registros" ADD CONSTRAINT "FK_ponto_reg_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);

        // Registro de ponto não se edita nem se apaga: o próprio banco recusa, mesmo que alguém rode SQL à mão.
        await queryRunner.query(`CREATE FUNCTION "ponto_registros_imutavel"() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'Registros de ponto não podem ser alterados nem apagados. Use um ajuste ou cancelamento.'; END; $$ LANGUAGE plpgsql`);
        await queryRunner.query(`CREATE TRIGGER "trg_ponto_registros_imutavel" BEFORE UPDATE OR DELETE ON "ponto_registros" FOR EACH ROW EXECUTE FUNCTION "ponto_registros_imutavel"()`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TRIGGER "trg_ponto_registros_imutavel" ON "ponto_registros"`);
        await queryRunner.query(`DROP FUNCTION "ponto_registros_imutavel"`);
        await queryRunner.query(`DROP TABLE "ponto_registros"`);
        await queryRunner.query(`DROP TABLE "ponto_desafios"`);
        await queryRunner.query(`DROP TABLE "ponto_terminais"`);
        await queryRunner.query(`DROP TABLE "ponto_biometrias"`);
        await queryRunner.query(`DROP TABLE "ponto_colaboradores"`);
        await queryRunner.query(`DROP TABLE "ponto_config"`);
        await queryRunner.query(`DROP TYPE "public"."ponto_registro_origem_enum"`);
        await queryRunner.query(`DROP TYPE "public"."ponto_registro_tipo_enum"`);
        await queryRunner.query(`DROP TYPE "public"."ponto_registro_metodo_enum"`);
        await queryRunner.query(`DROP TYPE "public"."ponto_metodo_enum"`);
    }

}
