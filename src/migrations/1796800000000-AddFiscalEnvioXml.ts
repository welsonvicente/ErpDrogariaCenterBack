import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Monitor Fiscal: envio dos XML em lote. Só acrescenta (nada é apagado nem reescrito):
 *  - configuração: modo de envio (padrão LOTE), horário (06:30) e quando o último lote rodou;
 *  - nota: origem do XML (SEFAZ; preparado para a integração futura com os e-mails dos fornecedores);
 *  - consulta: quantos documentos a SEFAZ entregou de novo (duplicados identificados);
 *  - fila de e-mails: último e-mail em que o documento foi e quando foi reservado;
 *  - histórico dos e-mails de XML (fiscal_envios_lote).
 */
export class AddFiscalEnvioXml1796800000000 implements MigrationInterface {
    name = 'AddFiscalEnvioXml1796800000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "fiscal_configuracoes" ADD "modo_envio_xml" character varying(10) NOT NULL DEFAULT 'LOTE'`);
        await queryRunner.query(`ALTER TABLE "fiscal_configuracoes" ADD "horario_envio_lote" character varying(5) NOT NULL DEFAULT '06:30'`);
        await queryRunner.query(`ALTER TABLE "fiscal_configuracoes" ADD "ultimo_lote_em" TIMESTAMP WITH TIME ZONE`);
        await queryRunner.query(`ALTER TABLE "fiscal_notas" ADD "origem" character varying(12) NOT NULL DEFAULT 'SEFAZ'`);
        await queryRunner.query(`ALTER TABLE "fiscal_consultas" ADD "duplicados" integer NOT NULL DEFAULT 0`);
        await queryRunner.query(`ALTER TABLE "fiscal_emails" ADD "lote_id" uuid`);
        await queryRunner.query(`ALTER TABLE "fiscal_emails" ADD "reservado_em" TIMESTAMP WITH TIME ZONE`);

        await queryRunner.query(`CREATE TABLE "fiscal_envios_lote" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "organizacao_id" uuid NOT NULL,
            "execucao_id" uuid NOT NULL,
            "origem" character varying(12) NOT NULL,
            "modo" character varying(10) NOT NULL,
            "parte" integer NOT NULL DEFAULT 1,
            "partes" integer NOT NULL DEFAULT 1,
            "situacao" character varying(10) NOT NULL,
            "destinatarios" jsonb NOT NULL DEFAULT '[]',
            "assunto" character varying(300) NOT NULL,
            "quantidade" integer NOT NULL DEFAULT 0,
            "tamanho_bytes" integer NOT NULL DEFAULT 0,
            "itens" jsonb NOT NULL DEFAULT '[]',
            "erro" text,
            "iniciado_em" TIMESTAMP WITH TIME ZONE NOT NULL,
            "concluido_em" TIMESTAMP WITH TIME ZONE,
            CONSTRAINT "PK_fiscal_envios_lote" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_fiscal_envios_lote_org_inicio" ON "fiscal_envios_lote" ("organizacao_id", "iniciado_em")`);
        await queryRunner.query(`CREATE INDEX "IDX_fiscal_envios_lote_org_execucao" ON "fiscal_envios_lote" ("organizacao_id", "execucao_id")`);
        await queryRunner.query(`ALTER TABLE "fiscal_envios_lote" ADD CONSTRAINT "FK_fiscal_envios_lote_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "fiscal_envios_lote"`);
        await queryRunner.query(`ALTER TABLE "fiscal_emails" DROP COLUMN "reservado_em"`);
        await queryRunner.query(`ALTER TABLE "fiscal_emails" DROP COLUMN "lote_id"`);
        await queryRunner.query(`ALTER TABLE "fiscal_consultas" DROP COLUMN "duplicados"`);
        await queryRunner.query(`ALTER TABLE "fiscal_notas" DROP COLUMN "origem"`);
        await queryRunner.query(`ALTER TABLE "fiscal_configuracoes" DROP COLUMN "ultimo_lote_em"`);
        await queryRunner.query(`ALTER TABLE "fiscal_configuracoes" DROP COLUMN "horario_envio_lote"`);
        await queryRunner.query(`ALTER TABLE "fiscal_configuracoes" DROP COLUMN "modo_envio_xml"`);
    }
}
