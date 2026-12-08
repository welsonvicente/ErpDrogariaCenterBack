import { MigrationInterface, QueryRunner } from "typeorm";

/** Monitor Fiscal (2ª entrega): histórico das manifestações do destinatário enviadas à SEFAZ. */
export class AddFiscalManifestacoes1796400000000 implements MigrationInterface {
    name = 'AddFiscalManifestacoes1796400000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "fiscal_manifestacoes" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "organizacao_id" uuid NOT NULL,
            "nota_id" uuid,
            "chave" character varying(44) NOT NULL,
            "tipo" character varying(16) NOT NULL,
            "tipo_evento" character varying(6) NOT NULL,
            "sequencia" integer NOT NULL DEFAULT 1,
            "origem" character varying(10) NOT NULL,
            "situacao" character varying(12) NOT NULL,
            "cstat" integer,
            "motivo" text,
            "protocolo" character varying(20),
            "justificativa" text,
            "ambiente" integer NOT NULL,
            "usuario_nome" character varying(160),
            "enviado_em" TIMESTAMP WITH TIME ZONE NOT NULL,
            "xml_enviado" text,
            "xml_retorno" text,
            CONSTRAINT "PK_fiscal_manifestacoes" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_fiscal_manifestacoes_chave" ON "fiscal_manifestacoes" ("organizacao_id", "chave")`);
        await queryRunner.query(`CREATE INDEX "IDX_fiscal_manifestacoes_enviado" ON "fiscal_manifestacoes" ("organizacao_id", "enviado_em")`);
        await queryRunner.query(`ALTER TABLE "fiscal_manifestacoes" ADD CONSTRAINT "FK_fiscal_manifestacoes_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "fiscal_manifestacoes"`);
    }
}
