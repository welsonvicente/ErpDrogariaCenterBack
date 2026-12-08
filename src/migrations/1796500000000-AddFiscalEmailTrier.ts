import { MigrationInterface, QueryRunner } from "typeorm";

/** Monitor Fiscal: caixa de e-mail do Trier (recebe só o XML de cada nota completa). */
export class AddFiscalEmailTrier1796500000000 implements MigrationInterface {
    name = 'AddFiscalEmailTrier1796500000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "fiscal_configuracoes" ADD "email_trier" character varying(160)`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "fiscal_configuracoes" DROP COLUMN "email_trier"`);
    }
}
