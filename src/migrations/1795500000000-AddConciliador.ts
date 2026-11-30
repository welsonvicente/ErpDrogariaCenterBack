import { MigrationInterface, QueryRunner } from "typeorm";

/** Conciliador Trier: estado de trabalho (jsonb) e arquivos originais (bytea) guardados por organização. */
export class AddConciliador1795500000000 implements MigrationInterface {
    name = 'AddConciliador1795500000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "conciliador_sessoes" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "dados" jsonb NOT NULL, "tamanho_bytes" integer NOT NULL, "atualizado_por_nome" character varying(160), "atualizado_em" TIMESTAMP WITH TIME ZONE NOT NULL, "criado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_conciliador_sessoes" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_conciliador_sessoes_org" ON "conciliador_sessoes" ("organizacao_id")`);
        await queryRunner.query(`CREATE TABLE "conciliador_arquivos" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "chave" character varying(20) NOT NULL, "nome" character varying(255) NOT NULL, "tipo_conteudo" character varying(120) NOT NULL DEFAULT 'application/octet-stream', "tamanho" integer NOT NULL, "conteudo" bytea NOT NULL, "enviado_por_nome" character varying(160), "enviado_em" TIMESTAMP WITH TIME ZONE NOT NULL, CONSTRAINT "uk_conciliador_arquivo_fonte" UNIQUE ("organizacao_id", "chave"), CONSTRAINT "PK_conciliador_arquivos" PRIMARY KEY ("id"))`);
        await queryRunner.query(`ALTER TABLE "conciliador_sessoes" ADD CONSTRAINT "FK_conciliador_sessoes_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "conciliador_arquivos" ADD CONSTRAINT "FK_conciliador_arquivos_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "conciliador_arquivos"`);
        await queryRunner.query(`DROP TABLE "conciliador_sessoes"`);
    }

}
