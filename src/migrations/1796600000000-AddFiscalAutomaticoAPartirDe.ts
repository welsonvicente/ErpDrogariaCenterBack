import { MigrationInterface, QueryRunner } from "typeorm";

/** Monitor Fiscal: trava de data das rotinas automáticas (ciência automática e envio ao Trier). */
export class AddFiscalAutomaticoAPartirDe1796600000000 implements MigrationInterface {
    name = 'AddFiscalAutomaticoAPartirDe1796600000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "fiscal_configuracoes" ADD "automatico_a_partir_de" date`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "fiscal_configuracoes" DROP COLUMN "automatico_a_partir_de"`);
    }
}
