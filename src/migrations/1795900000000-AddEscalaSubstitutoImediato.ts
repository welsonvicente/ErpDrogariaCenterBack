import { MigrationInterface, QueryRunner } from "typeorm";

/** Escalas: marca o substituto imediato de Entregas (nunca folga junto com os entregadores). */
export class AddEscalaSubstitutoImediato1795900000000 implements MigrationInterface {
    name = 'AddEscalaSubstitutoImediato1795900000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" ADD "substituto_imediato" boolean NOT NULL DEFAULT false`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" DROP COLUMN "substituto_imediato"`);
    }
}
