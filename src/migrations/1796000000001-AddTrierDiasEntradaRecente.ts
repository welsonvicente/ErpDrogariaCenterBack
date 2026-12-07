import { MigrationInterface, QueryRunner } from "typeorm";

/** Produto que chegou há poucos dias não pode ser "parado": ainda não teve tempo de vender. */
export class AddTrierDiasEntradaRecente1796000000001 implements MigrationInterface {
    name = 'AddTrierDiasEntradaRecente1796000000001'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "trier_conexoes" ADD "dias_entrada_recente" integer NOT NULL DEFAULT 0`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "trier_conexoes" DROP COLUMN "dias_entrada_recente"`);
    }

}
