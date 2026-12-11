import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Ferramentas liberadas por pessoa (ver utils/permissoes.ts). Nulo = sem restrição (gerente vê tudo, como antes;
 * funcionário não vê nada do painel), então ninguém perde acesso no deploy.
 */
export class AddUsuarioPermissoes1796900000000 implements MigrationInterface {
    name = 'AddUsuarioPermissoes1796900000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "usuarios" ADD "permissoes" jsonb`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "usuarios" DROP COLUMN "permissoes"`);
    }

}
