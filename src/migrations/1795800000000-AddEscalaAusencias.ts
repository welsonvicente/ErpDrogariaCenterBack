import { MigrationInterface, QueryRunner } from "typeorm";

/** Escalas: períodos de ausência (férias, atestado…) que o gerador respeita ao montar e reorganizar a escala. */
export class AddEscalaAusencias1795800000000 implements MigrationInterface {
    name = 'AddEscalaAusencias1795800000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "escala_ausencias" ("id" uuid NOT NULL DEFAULT uuid_generate_v4(), "organizacao_id" uuid NOT NULL, "usuario_id" uuid NOT NULL, "tipo" character varying(20) NOT NULL DEFAULT 'FERIAS', "data_inicio" date NOT NULL, "data_fim" date NOT NULL, "observacao" character varying(300), "criado_por_nome" character varying(160), "criado_em" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_escala_ausencias" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_escala_ausencias_usuario" ON "escala_ausencias" ("usuario_id")`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP INDEX "IDX_escala_ausencias_usuario"`);
        await queryRunner.query(`DROP TABLE "escala_ausencias"`);
    }
}
