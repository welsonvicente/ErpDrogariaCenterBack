import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Escalas: restrições individuais do colaborador (admissão, vínculo, domingo/feriado, horários indisponíveis e almoço fixo).
 * Todas as colunas têm padrão neutro: quem já está cadastrado continua exatamente como estava.
 */
export class AddEscalaColaboradorRestricoes1797000000000 implements MigrationInterface {
    name = 'AddEscalaColaboradorRestricoes1797000000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" ADD "data_admissao" date`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" ADD "vinculo" character varying(20)`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" ADD "trabalha_domingo" boolean NOT NULL DEFAULT true`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" ADD "trabalha_feriado" boolean NOT NULL DEFAULT true`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" ADD "indisponibilidades" jsonb NOT NULL DEFAULT '[]'`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" ADD "intervalo_inicio_fixo" character varying(5)`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" DROP COLUMN "intervalo_inicio_fixo"`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" DROP COLUMN "indisponibilidades"`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" DROP COLUMN "trabalha_feriado"`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" DROP COLUMN "trabalha_domingo"`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" DROP COLUMN "vinculo"`);
        await queryRunner.query(`ALTER TABLE "escala_colaboradores" DROP COLUMN "data_admissao"`);
    }
}
