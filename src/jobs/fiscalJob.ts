import cron from 'node-cron';
import { AppDataSource } from '../config/data-source';
import { logger } from '../config/logger';
import { FiscalConfiguracao } from '../models/Fiscal';
import { FiscalDistribuicaoService } from '../services/FiscalDistribuicaoService';
import { FiscalEmailService } from '../services/FiscalEmailService';

/**
 * Agendador do Monitor Fiscal. A cada 5 minutos só VERIFICA se alguma organização está na hora de consultar
 * (consulta ligada + `proximaConsultaEm` vencido); quem decide o intervalo real (≥ 1 h) é o próprio serviço, que
 * grava a próxima hora permitida a cada resposta da SEFAZ. Também esvazia a fila de e-mails.
 *
 * Só é registrado em `server.ts` (nunca em `app.ts`), como os outros jobs.
 */
export async function rodarCicloFiscal(): Promise<void> {
  await FiscalDistribuicaoService.executarAgendadas();
  const organizacoes = await AppDataSource.getRepository(FiscalConfiguracao).find({ select: ['organizacaoId'] });
  for (const { organizacaoId } of organizacoes) {
    await FiscalEmailService.processarFila(organizacaoId);
  }
}

let rodando = false;

export function iniciarJobFiscal() {
  cron.schedule('*/5 * * * *', () => {
    if (rodando) return;
    rodando = true;
    rodarCicloFiscal()
      .catch((erro) => logger.error('Job do Monitor Fiscal falhou', { mensagem: erro instanceof Error ? erro.message : String(erro) }))
      .finally(() => {
        rodando = false;
      });
  });
}
