import { MigrationInterface, QueryRunner } from "typeorm";

/** Monitor Fiscal: configuração, certificado A1 cifrado, notas, eventos, histórico de consultas e fila de e-mails. */
export class AddMonitorFiscal1796100000000 implements MigrationInterface {
    name = 'AddMonitorFiscal1796100000000'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "fiscal_configuracoes" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "organizacao_id" uuid NOT NULL,
            "cnpj" character varying(14) NOT NULL,
            "uf_autor" integer NOT NULL DEFAULT 26,
            "ambiente" integer NOT NULL DEFAULT 2,
            "consulta_ativa" boolean NOT NULL DEFAULT false,
            "intervalo_minutos" integer NOT NULL DEFAULT 60,
            "emails_destino" jsonb NOT NULL DEFAULT '[]',
            "enviar_email" boolean NOT NULL DEFAULT true,
            "avisar_resumo" boolean NOT NULL DEFAULT true,
            "anexar_danfe" boolean NOT NULL DEFAULT true,
            "limite_anexos_mb" integer NOT NULL DEFAULT 15,
            "ciencia_automatica" boolean NOT NULL DEFAULT false,
            "ult_nsu" character varying(15) NOT NULL DEFAULT '000000000000000',
            "max_nsu" character varying(15) NOT NULL DEFAULT '000000000000000',
            "proxima_consulta_em" TIMESTAMP WITH TIME ZONE,
            "bloqueado_ate" TIMESTAMP WITH TIME ZONE,
            "ultima_consulta_em" TIMESTAMP WITH TIME ZONE,
            "ultimo_cstat" integer,
            "ultimo_motivo" text,
            "criado_em" TIMESTAMP NOT NULL DEFAULT now(),
            "atualizado_em" TIMESTAMP NOT NULL DEFAULT now(),
            CONSTRAINT "PK_fiscal_configuracoes" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_fiscal_configuracoes_org" ON "fiscal_configuracoes" ("organizacao_id")`);
        await queryRunner.query(`ALTER TABLE "fiscal_configuracoes" ADD CONSTRAINT "FK_fiscal_configuracoes_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);

        await queryRunner.query(`CREATE TABLE "fiscal_certificados" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "organizacao_id" uuid NOT NULL,
            "pfx_cifrado" text NOT NULL,
            "senha_cifrada" text NOT NULL,
            "titular" character varying(200) NOT NULL,
            "cnpj" character varying(14),
            "valido_de" TIMESTAMP WITH TIME ZONE NOT NULL,
            "valido_ate" TIMESTAMP WITH TIME ZONE NOT NULL,
            "ativo" boolean NOT NULL DEFAULT true,
            "enviado_por" character varying(160),
            "criado_em" TIMESTAMP NOT NULL DEFAULT now(),
            CONSTRAINT "PK_fiscal_certificados" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_fiscal_certificados_org_ativo" ON "fiscal_certificados" ("organizacao_id", "ativo")`);
        await queryRunner.query(`ALTER TABLE "fiscal_certificados" ADD CONSTRAINT "FK_fiscal_certificados_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);

        await queryRunner.query(`CREATE TABLE "fiscal_notas" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "organizacao_id" uuid NOT NULL,
            "chave" character varying(44) NOT NULL,
            "nsu" character varying(15) NOT NULL,
            "tipo_documento" character varying(10) NOT NULL,
            "situacao" character varying(12) NOT NULL DEFAULT 'AUTORIZADA',
            "emitente_cnpj" character varying(14),
            "emitente_nome" character varying(200),
            "numero" character varying(12),
            "serie" character varying(5),
            "data_emissao" TIMESTAMP WITH TIME ZONE,
            "data_autorizacao" TIMESTAMP WITH TIME ZONE,
            "valor_total" numeric(14,2),
            "protocolo" character varying(20),
            "xml" text,
            "itens" jsonb NOT NULL DEFAULT '[]',
            "cancelada_em" TIMESTAMP WITH TIME ZONE,
            "manifestacao" character varying(20) NOT NULL DEFAULT 'SEM_MANIFESTACAO',
            "lida" boolean NOT NULL DEFAULT false,
            "observacao" text,
            "criado_em" TIMESTAMP NOT NULL DEFAULT now(),
            "atualizado_em" TIMESTAMP NOT NULL DEFAULT now(),
            CONSTRAINT "PK_fiscal_notas" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_fiscal_notas_org_chave" ON "fiscal_notas" ("organizacao_id", "chave")`);
        await queryRunner.query(`CREATE INDEX "IDX_fiscal_notas_org_emissao" ON "fiscal_notas" ("organizacao_id", "data_emissao")`);
        await queryRunner.query(`CREATE INDEX "IDX_fiscal_notas_org_emitente" ON "fiscal_notas" ("organizacao_id", "emitente_cnpj")`);
        await queryRunner.query(`ALTER TABLE "fiscal_notas" ADD CONSTRAINT "FK_fiscal_notas_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);

        await queryRunner.query(`CREATE TABLE "fiscal_eventos" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "organizacao_id" uuid NOT NULL,
            "chave" character varying(44) NOT NULL,
            "tipo_evento" character varying(6) NOT NULL,
            "sequencia" integer NOT NULL DEFAULT 1,
            "descricao" character varying(200) NOT NULL DEFAULT '',
            "protocolo" character varying(20),
            "data_evento" TIMESTAMP WITH TIME ZONE,
            "nsu" character varying(15) NOT NULL,
            "xml" text NOT NULL,
            "criado_em" TIMESTAMP NOT NULL DEFAULT now(),
            CONSTRAINT "PK_fiscal_eventos" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_fiscal_eventos_unico" ON "fiscal_eventos" ("organizacao_id", "chave", "tipo_evento", "sequencia")`);
        await queryRunner.query(`ALTER TABLE "fiscal_eventos" ADD CONSTRAINT "FK_fiscal_eventos_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);

        await queryRunner.query(`CREATE TABLE "fiscal_consultas" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "organizacao_id" uuid NOT NULL,
            "origem" character varying(10) NOT NULL,
            "ambiente" integer NOT NULL,
            "iniciada_em" TIMESTAMP WITH TIME ZONE NOT NULL,
            "terminou_em" TIMESTAMP WITH TIME ZONE,
            "nsu_inicial" character varying(15) NOT NULL,
            "nsu_final" character varying(15) NOT NULL,
            "max_nsu" character varying(15),
            "chamadas" integer NOT NULL DEFAULT 0,
            "cstat" integer,
            "motivo" text,
            "documentos" integer NOT NULL DEFAULT 0,
            "notas_novas" integer NOT NULL DEFAULT 0,
            "eventos" integer NOT NULL DEFAULT 0,
            "cancelamentos" integer NOT NULL DEFAULT 0,
            "sucesso" boolean NOT NULL DEFAULT true,
            "erro" text,
            CONSTRAINT "PK_fiscal_consultas" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_fiscal_consultas_org_inicio" ON "fiscal_consultas" ("organizacao_id", "iniciada_em")`);
        await queryRunner.query(`ALTER TABLE "fiscal_consultas" ADD CONSTRAINT "FK_fiscal_consultas_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);

        await queryRunner.query(`CREATE TABLE "fiscal_emails" (
            "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
            "organizacao_id" uuid NOT NULL,
            "nota_id" uuid NOT NULL,
            "tipo" character varying(6) NOT NULL,
            "situacao" character varying(20) NOT NULL DEFAULT 'PENDENTE',
            "destinatarios" jsonb NOT NULL DEFAULT '[]',
            "tentativas" integer NOT NULL DEFAULT 0,
            "proxima_tentativa_em" TIMESTAMP WITH TIME ZONE,
            "enviado_em" TIMESTAMP WITH TIME ZONE,
            "por_link" boolean NOT NULL DEFAULT false,
            "erro" text,
            "criado_em" TIMESTAMP NOT NULL DEFAULT now(),
            "atualizado_em" TIMESTAMP NOT NULL DEFAULT now(),
            CONSTRAINT "PK_fiscal_emails" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_fiscal_emails_nota_tipo" ON "fiscal_emails" ("organizacao_id", "nota_id", "tipo")`);
        await queryRunner.query(`CREATE INDEX "IDX_fiscal_emails_org_situacao" ON "fiscal_emails" ("organizacao_id", "situacao")`);
        await queryRunner.query(`ALTER TABLE "fiscal_emails" ADD CONSTRAINT "FK_fiscal_emails_org" FOREIGN KEY ("organizacao_id") REFERENCES "organizacoes"("id") ON DELETE CASCADE`);
        await queryRunner.query(`ALTER TABLE "fiscal_emails" ADD CONSTRAINT "FK_fiscal_emails_nota" FOREIGN KEY ("nota_id") REFERENCES "fiscal_notas"("id") ON DELETE CASCADE`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`DROP TABLE "fiscal_emails"`);
        await queryRunner.query(`DROP TABLE "fiscal_consultas"`);
        await queryRunner.query(`DROP TABLE "fiscal_eventos"`);
        await queryRunner.query(`DROP TABLE "fiscal_notas"`);
        await queryRunner.query(`DROP TABLE "fiscal_certificados"`);
        await queryRunner.query(`DROP TABLE "fiscal_configuracoes"`);
    }

}
