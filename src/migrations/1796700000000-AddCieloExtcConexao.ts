import { MigrationInterface, QueryRunner } from "typeorm";

/** Acesso à API EXTC (Extrato Eletrônico) da Cielo por organização: credenciais, chave HMAC e certificado mTLS, tudo cifrado. */
export class AddCieloExtcConexao1796700000000 implements MigrationInterface {
    name = 'AddCieloExtcConexao1796700000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "cielo_extc_conexoes" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "ambiente" smallint NOT NULL DEFAULT 1, "merchant_code" character varying(20), "client_id_cifrado" text, "client_secret_cifrado" text, "client_id_final" character varying(8), "hmac_chave_cifrada" text, "certificado_cifrado" text, "chave_privada_cifrada" text, "certificado_valido_ate" TIMESTAMP, "certificado_assunto" character varying(200), "criado_em" TIMESTAMP NOT NULL DEFAULT now(), "atualizado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_cielo_extc_conexoes" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_cielo_extc_conexoes_org" ON "cielo_extc_conexoes" ("organizacao_id")`);
        await queryRunner.query(`ALTER TABLE "cielo_extc_conexoes" ADD CONSTRAINT "FK_cielo_extc_conexoes_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "cielo_extc_conexoes"`);
    }

}
