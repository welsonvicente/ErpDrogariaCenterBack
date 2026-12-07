import { MigrationInterface, QueryRunner } from "typeorm";

/** Escalas: pessoa que pode fazer qualquer horário no domingo/feriado (não segue o horário fixo desses dias). */
export class AddEscalaHorarioLivreDomingo1796300000000 implements MigrationInterface {
    name = 'AddEscalaHorarioLivreDomingo1796300000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" ADD "horario_livre_domingo" boolean NOT NULL DEFAULT false`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" DROP COLUMN "horario_livre_domingo"`);
    }
}
