import { MigrationInterface, QueryRunner } from "typeorm";

/** Conexão com a API do Trier por organização (URL do servidor da farmácia + token cifrado + critério de "parado"). */
export class AddTrierConexao1796000000000 implements MigrationInterface {
    name = 'AddTrierConexao1796000000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "trier_conexoes" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "url_base" character varying(300) NOT NULL, "token_cifrado" text NOT NULL, "dias_sem_venda" integer NOT NULL DEFAULT 90, "ultima_sincronizacao_em" TIMESTAMP WITH TIME ZONE, "ultimo_resultado" jsonb, "criado_em" TIMESTAMP NOT NULL DEFAULT now(), "atualizado_em" TIMESTAMP NOT NULL DEFAULT now(), CONSTRAINT "PK_trier_conexoes" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_trier_conexoes_org" ON "trier_conexoes" ("organizacao_id")`);
        await queryRunner.query(`ALTER TABLE "trier_conexoes" ADD CONSTRAINT "FK_trier_conexoes_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "trier_conexoes"`);
    }

}
