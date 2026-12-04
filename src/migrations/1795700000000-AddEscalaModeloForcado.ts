import { MigrationInterface, QueryRunner } from "typeorm";

/** Escalas: modelo (5x2, 6x1, 12x36) escolhido ao gerar, que vale para todos os colaboradores daquela escala. */
export class AddEscalaModeloForcado1795700000000 implements MigrationInterface {
    name = 'AddEscalaModeloForcado1795700000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "escalas" ADD "modelo_forcado" character varying(20)`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" ADD "status" character varying(20) NOT NULL DEFAULT 'ATIVO'`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" ADD "recado" text`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" ADD "recado_em" TIMESTAMP WITH TIME ZONE`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" DROP COLUMN "recado_em"`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" DROP COLUMN "recado"`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" DROP COLUMN "status"`);
        await queryRunner.query(`ALTER TABLE "escalas" DROP COLUMN "modelo_forcado"`);
    }
}
