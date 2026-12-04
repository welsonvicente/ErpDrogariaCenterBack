import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { Escala } from '../models/Escala';
import { datasDoPeriodo, diaDaSemana } from '../utils/escalas/tempo';
import { Conflito, ROTULO_SETOR_CURTO, SETORES, Turno } from '../utils/escalas/tipos';
import { minutosTrabalhados } from '../utils/escalas/validador';
import { CoberturaDia } from '../utils/escalas/tipos';

const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
const VERMELHO = 'E30613';
const VERDE_ESCURO = '173C3A';
const fmtDia = (d: string) => `${DIAS[diaDaSemana(d)]} ${d.slice(8, 10)}/${d.slice(5, 7)}`;
const fmtData = (d: string) => d.split('-').reverse().join('/');
const fmtHoras = (min: number) => `${Math.floor(min / 60)}h${min % 60 ? String(min % 60).padStart(2, '0') : ''}`;

export interface PessoaExport {
  usuarioId: string;
  nome: string;
  cargo: string;
}

export interface DadosExportEscala {
  escala: Pick<Escala, 'nome' | 'dataInicio' | 'dataFim' | 'status' | 'versao' | 'simulacao' | 'publicadaPorNome' | 'publicadaEm'>;
  pessoas: PessoaExport[];
  turnos: Turno[];
  conflitos: Conflito[];
  cobertura: CoberturaDia[];
}

function textoDoDia(t: Turno | undefined): { texto: string; cor: string | null } {
  if (!t) return { texto: '—', cor: null };
  if (t.tipo === 'FOLGA') return { texto: 'Folga', cor: 'FFD9D9' };
  if (t.tipo === 'AUSENCIA') return { texto: 'Ausente', cor: 'E5E7EB' };
  const base = `${t.inicio}–${t.fim}`;
  const setor = t.setor ? ROTULO_SETOR_CURTO[t.setor] : '';
  if (t.funcao === 'SUBSTITUTO') return { texto: `${base}\n${setor} (subst.)`, cor: 'DCEBFF' };
  if (t.origem !== 'AUTO') return { texto: `${base}\n${setor}`, cor: 'EBE0FF' };
  return { texto: `${base}\n${setor}`, cor: null };
}

export class EscalaExportService {
  static async escalaExcel(d: DadosExportEscala): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Drogaria Center ERP';
    wb.created = new Date();
    const datas = datasDoPeriodo(d.escala.dataInicio, d.escala.dataFim);
    const sheet = wb.addWorksheet('Escala');
    sheet.mergeCells(1, 1, 1, datas.length + 3);
    sheet.getCell('A1').value = `${d.escala.nome} — ${fmtData(d.escala.dataInicio)} a ${fmtData(d.escala.dataFim)}${d.escala.simulacao ? ' (SIMULAÇÃO)' : ''}`;
    sheet.getCell('A1').font = { bold: true, size: 14, color: { argb: `FF${VERDE_ESCURO}` } };
    sheet.addRow([]);
    const cab = sheet.addRow(['Colaborador', 'Cargo', ...datas.map(fmtDia), 'Horas']);
    cab.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cab.eachCell((c) => {
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${VERDE_ESCURO}` } };
      c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    });
    for (const p of d.pessoas) {
      const dele = d.turnos.filter((t) => t.usuarioId === p.usuarioId);
      const linha = sheet.addRow([p.nome, p.cargo, ...datas.map((dia) => textoDoDia(dele.find((t) => t.data === dia)).texto), fmtHoras(dele.reduce((acc, t) => acc + minutosTrabalhados(t), 0))]);
      linha.height = 32;
      datas.forEach((dia, i) => {
        const cor = textoDoDia(dele.find((t) => t.data === dia)).cor;
        const cell = linha.getCell(i + 3);
        cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        if (cor) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${cor}` } };
      });
    }
    sheet.getColumn(1).width = 22;
    sheet.getColumn(2).width = 16;
    datas.forEach((_, i) => (sheet.getColumn(i + 3).width = 15));
    sheet.getColumn(datas.length + 3).width = 9;
    sheet.views = [{ state: 'frozen', xSplit: 2, ySplit: 3 }];

    const cob = wb.addWorksheet('Cobertura');
    const cabCob = cob.addRow(['Dia', 'Setor', ...Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}h`)]);
    cabCob.font = { bold: true };
    for (const dia of d.cobertura) {
      for (const setor of SETORES) {
        const linha = cob.addRow([fmtDia(dia.data), ROTULO_SETOR_CURTO[setor], ...dia.porSetor[setor].map((h) => (h.status === 'FECHADO' ? '' : `${h.presentes}/${h.minimo}`))]);
        dia.porSetor[setor].forEach((h, i) => {
          const cor = h.status === 'FALTA' ? 'FFC9C9' : h.status === 'MINIMO' ? 'FFF3B0' : h.status === 'REFORCO' ? 'CFE3FF' : h.status === 'ADEQUADA' || h.status === 'EXCESSO' ? 'D4EDC4' : null;
          if (cor) linha.getCell(i + 3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: `FF${cor}` } };
          linha.getCell(i + 3).alignment = { horizontal: 'center' };
        });
      }
    }
    cob.getColumn(1).width = 11;
    cob.getColumn(2).width = 12;

    const conf = wb.addWorksheet('Conflitos');
    conf.addRow(['Gravidade', 'Tipo', 'Mensagem']).font = { bold: true };
    for (const c of d.conflitos) conf.addRow([c.gravidade, c.tipo, c.mensagem]);
    conf.getColumn(1).width = 12;
    conf.getColumn(2).width = 26;
    conf.getColumn(3).width = 100;

    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  static escalaPdf(d: DadosExportEscala): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 28 });
      const partes: Buffer[] = [];
      doc.on('data', (p: Buffer) => partes.push(p));
      doc.on('end', () => resolve(Buffer.concat(partes)));
      doc.on('error', reject);

      const datas = datasDoPeriodo(d.escala.dataInicio, d.escala.dataFim);
      const larguraNome = 110;
      const porPagina = 7;
      const larg = (doc.page.width - 56 - larguraNome) / porPagina;
      const alturaLinha = 34;

      for (let ini = 0; ini < datas.length; ini += porPagina) {
        if (ini > 0) doc.addPage();
        const grupo = datas.slice(ini, ini + porPagina);
        doc.rect(28, 24, doc.page.width - 56, 6).fill(`#${VERMELHO}`);
        doc.fillColor(`#${VERDE_ESCURO}`).font('Helvetica-Bold').fontSize(15).text(`${d.escala.nome}${d.escala.simulacao ? ' (SIMULAÇÃO)' : ''}`, 28, 38);
        doc.fillColor('#555').font('Helvetica').fontSize(9).text(`${fmtData(d.escala.dataInicio)} a ${fmtData(d.escala.dataFim)} · versão ${d.escala.versao} · ${d.escala.status}${d.escala.publicadaPorNome ? ` · publicada por ${d.escala.publicadaPorNome}` : ''}`, 28, 58);
        let y = 76;
        doc.rect(28, y, doc.page.width - 56, 20).fill(`#${VERDE_ESCURO}`);
        doc.fillColor('#fff').font('Helvetica-Bold').fontSize(8).text('Colaborador', 34, y + 6);
        grupo.forEach((dia, i) => doc.text(fmtDia(dia), 28 + larguraNome + i * larg, y + 6, { width: larg, align: 'center' }));
        y += 20;
        for (const p of d.pessoas) {
          const dele = d.turnos.filter((t) => t.usuarioId === p.usuarioId);
          if (y + alturaLinha > doc.page.height - 40) {
            doc.addPage();
            y = 30;
          }
          doc.rect(28, y, doc.page.width - 56, alturaLinha).strokeColor('#ddd').lineWidth(0.5).stroke();
          doc.fillColor('#111').font('Helvetica-Bold').fontSize(8).text(p.nome, 34, y + 8, { width: larguraNome - 8 });
          doc.fillColor('#777').font('Helvetica').fontSize(7).text(p.cargo, 34, y + 19, { width: larguraNome - 8 });
          grupo.forEach((dia, i) => {
            const { texto, cor } = textoDoDia(dele.find((t) => t.data === dia));
            const x = 28 + larguraNome + i * larg;
            if (cor) doc.rect(x + 1, y + 1, larg - 2, alturaLinha - 2).fill(`#${cor}`);
            doc.fillColor('#111').font('Helvetica').fontSize(7).text(texto, x + 2, y + (texto.includes('\n') ? 7 : 13), { width: larg - 4, align: 'center' });
          });
          y += alturaLinha;
        }
        doc.fillColor('#777').fontSize(7).text('Vermelho claro = folga · Azul = cobrindo outra função · Roxo = editado manualmente/troca · Cinza = ausência', 28, y + 8);
      }
      doc.end();
    });
  }

  // ---------------------------------------------------------------- relatórios

  static async relatorioExcel(r: RelatorioParaExport): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'Drogaria Center ERP';
    const add = (nome: string, cabecalho: string[], linhas: Array<Array<string | number>>, largura = 18) => {
      const s = wb.addWorksheet(nome);
      const c = s.addRow(cabecalho);
      c.font = { bold: true };
      c.eachCell((cell) => (cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEAF7CC' } }));
      linhas.forEach((l) => s.addRow(l));
      s.columns.forEach((col) => (col.width = largura));
      s.getColumn(1).width = 26;
    };
    add('Colaboradores', ['Colaborador', 'Cargo', 'Horas', 'Acima da carga (h)', 'Dias trabalhados', 'Folgas', 'Ausências', 'Domingos trabalhados', 'Domingos de folga', 'Como substituto', 'Como reforço'], r.colaboradores.map((c) => [c.nome, c.cargo, c.horasTrabalhadas, c.horasAcimaDaCarga, c.diasTrabalhados, c.folgas, c.ausencias, c.domingosTrabalhados, c.domingosDeFolga, c.comoSubstituto, c.comoReforco]));
    add('Cobertura', ['Setor', 'Horas em falta', 'Horas sem ninguém', 'Pessoas-hora faltando', 'Horas no mínimo', 'Horas com reforço', 'Horas com excesso'], r.cobertura.porSetor.map((s) => [s.setorNome, s.horasEmFalta, s.horasSemNinguem, s.pessoaHorasFaltando, s.horasNoMinimo, s.horasDeReforco, s.horasComExcesso]));
    add('Dias com falta', ['Dia', 'Setor', 'Horas em falta', 'Faixas'], r.cobertura.diasComFalta.map((d) => [fmtData(d.data), d.setorNome, d.horasEmFalta, d.faixas.join(', ')]));
    add('Turnos', ['Modelo', 'Total'], r.distribuicao.porModelo.map((m) => [m.nome, m.total]));
    add('Substitutos e reforços', ['Dia', 'Colaborador', 'Função', 'Horário', 'Cobrindo'], r.substitutos.map((s) => [fmtData(s.data), s.nome, s.funcao ?? '', `${s.inicio}–${s.fim}`, s.cobrindoNome ?? '']));
    add('Trocas', ['Tipo', 'Status', 'Dia', 'Solicitante', 'Colega', 'Decidido por'], r.trocas.itens.map((t) => [t.tipo, t.status, fmtData(t.dataOrigem), t.solicitanteNome, t.destinatarioNome ?? '', t.decididoPorNome ?? '']));
    add('Alterações', ['Quando', 'Ação', 'Dia', 'Colaborador', 'Quem alterou', 'Motivo'], r.alteracoes.map((a) => [new Date(a.criadoEm).toLocaleString('pt-BR'), a.acao, a.data ? fmtData(a.data) : '', a.usuarioAlvoNome ?? '', a.autorNome, a.motivo ?? '']));
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  static relatorioPdf(r: RelatorioParaExport): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', margin: 36 });
      const partes: Buffer[] = [];
      doc.on('data', (p: Buffer) => partes.push(p));
      doc.on('end', () => resolve(Buffer.concat(partes)));
      doc.on('error', reject);
      doc.rect(36, 30, doc.page.width - 72, 5).fill(`#${VERMELHO}`);
      doc.fillColor(`#${VERDE_ESCURO}`).font('Helvetica-Bold').fontSize(16).text('Relatório de escalas', 36, 44);
      doc.fillColor('#555').font('Helvetica').fontSize(9).text(`${fmtData(r.periodo.inicio)} a ${fmtData(r.periodo.fim)}`, 36, 64);
      const titulo = (t: string) => {
        if (doc.y > 700) doc.addPage();
        doc.moveDown(0.8).fillColor(`#${VERDE_ESCURO}`).font('Helvetica-Bold').fontSize(11).text(t);
        doc.moveDown(0.2).fillColor('#111').font('Helvetica').fontSize(8.5);
      };
      const linha = (t: string) => {
        if (doc.y > 760) doc.addPage();
        doc.text(t);
      };
      titulo('Resumo');
      linha(`Colaboradores: ${r.totais.colaboradores} · Horas trabalhadas: ${r.totais.horasTrabalhadas}h · Folgas: ${r.totais.folgas}`);
      linha(`Dias com falta de gente: ${r.totais.diasComFalta} · Horas de reforço atendido: ${r.totais.horasDeReforcoAtendido} · Trocas: ${r.totais.trocas} · Alterações: ${r.totais.alteracoes}`);
      titulo('Horas e folgas por colaborador');
      for (const c of r.colaboradores) linha(`${c.nome} — ${c.horasTrabalhadas}h (acima da carga: ${c.horasAcimaDaCarga}h) · ${c.diasTrabalhados} dias · ${c.folgas} folgas · ${c.ausencias} ausências · domingos: ${c.domingosTrabalhados} trabalhados / ${c.domingosDeFolga} de folga`);
      titulo('Cobertura por setor');
      for (const s of r.cobertura.porSetor) linha(`${s.setorNome}: ${s.horasEmFalta}h abaixo do mínimo (${s.horasSemNinguem}h sem ninguém), ${s.horasNoMinimo}h no mínimo, ${s.horasDeReforco}h com reforço, ${s.horasComExcesso}h com excesso`);
      titulo('Dias com falta');
      if (r.cobertura.diasComFalta.length === 0) linha('Nenhum.');
      for (const d of r.cobertura.diasComFalta.slice(0, 60)) linha(`${fmtData(d.data)} — ${d.setorNome}: ${d.faixas.join(', ')}`);
      titulo('Distribuição de turnos');
      for (const m of r.distribuicao.porModelo) linha(`${m.nome}: ${m.total}`);
      titulo('Trocas');
      linha(r.trocas.porStatus.map((s) => `${s.nome}: ${s.total}`).join(' · ') || 'Nenhuma.');
      doc.end();
    });
  }
}

export type RelatorioParaExport = Awaited<ReturnType<typeof import('./EscalaRelatorioService').EscalaRelatorioService.gerar>>;
