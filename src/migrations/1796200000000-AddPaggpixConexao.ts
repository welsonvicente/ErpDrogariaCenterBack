import { MigrationInterface, QueryRunner } from "typeorm";

/** Credenciais da API do PaggPix por organização (Client ID e Secret cifrados), para o Conciliador buscar os PIX direto. */
export class AddPaggpixConexao1796200000000 implements MigrationInterface {
    name = 'AddPaggpixConexao1796200000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "paggpix_conexoes" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "client_id_cifrado" text NOT NULL, "client_secret_cifrado" text NOT NULL, "client_id_final" character varying(8) NOT NULL, "criado_em" TIMESTAMP NOT NULL DEFAULT now(), "atualizado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_paggpix_conexoes" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_paggpix_conexoes_org" ON "paggpix_conexoes" ("organizacao_id")`);
        await queryRunner.query(`ALTER TABLE "paggpix_conexoes" ADD CONSTRAINT "FK_paggpix_conexoes_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "paggpix_conexoes"`);
    }

}
