/**
 * DANFE SIMPLIFICADO: um PDF de conferência gerado a partir do XML da NF-e. Não é o DANFE oficial (sem código de
 * barras nem todos os campos do leiaute) — serve para a gestão ler a nota; o documento fiscal é o XML.
 */
import PDFDocument from 'pdfkit';
import { formatarCnpj, NfeCompleta } from './nfe';

const moeda = (v: number | null | undefined) => (v === null || v === undefined ? '—' : v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' }));
const dataHora = (d: Date | null) => (d ? d.toLocaleString('pt-BR', { timeZone: 'America/Recife' }) : '—');
const chaveEmGrupos = (chave: string) => chave.replace(/(\d{4})(?=\d)/g, '$1 ');

export function gerarDanfeSimplificado(nota: NfeCompleta): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 36, info: { Title: `NF-e ${nota.numero ?? ''}`, Author: 'PharmaMind — Monitor Fiscal' } });
    const partes: Buffer[] = [];
    doc.on('data', (p: Buffer) => partes.push(p));
    doc.on('end', () => resolve(Buffer.concat(partes)));
    doc.on('error', reject);

    const verde = '#173C3A';
    doc.fillColor(verde).font('Helvetica-Bold').fontSize(15).text('DANFE SIMPLIFICADO — NF-e', { align: 'left' });
    doc.fillColor('#666').font('Helvetica').fontSize(8).text('Documento de conferência gerado pelo PharmaMind. Não substitui o DANFE oficial; o documento fiscal é o XML.');
    doc.moveDown(0.6);

    const bloco = (rotulo: string, valor: string) => {
      doc.fillColor('#666').font('Helvetica').fontSize(7.5).text(rotulo.toUpperCase());
      doc.fillColor('#000').font('Helvetica-Bold').fontSize(10).text(valor || '—');
      doc.moveDown(0.3);
    };
    bloco('Chave de acesso', chaveEmGrupos(nota.chave));
    bloco('Número / Série', `${nota.numero ?? '—'} / ${nota.serie ?? '—'}`);
    bloco('Emissão', dataHora(nota.dataEmissao));
    bloco('Autorização', `${nota.protocolo ?? '—'}  ·  ${dataHora(nota.dataAutorizacao)}`);
    bloco('Situação', nota.situacao);
    bloco('Emitente', `${nota.emitenteNome ?? '—'}  —  ${formatarCnpj(nota.emitenteCnpj)}`);
    bloco('Destinatário', `${nota.destinatarioNome ?? '—'}  —  ${formatarCnpj(nota.destinatarioCnpj)}`);
    bloco('Valor total da nota', moeda(nota.valorTotal));

    doc.moveDown(0.4).fillColor(verde).font('Helvetica-Bold').fontSize(11).text('Itens');
    doc.moveTo(36, doc.y + 2).lineTo(559, doc.y + 2).strokeColor(verde).lineWidth(0.8).stroke();
    doc.moveDown(0.5);

    const colunas = [
      { x: 36, w: 52, t: 'Código' },
      { x: 90, w: 215, t: 'Descrição' },
      { x: 308, w: 52, t: 'NCM' },
      { x: 362, w: 32, t: 'Un.' },
      { x: 396, w: 40, t: 'Qtd.' },
      { x: 438, w: 58, t: 'Vl. unit.' },
      { x: 498, w: 61, t: 'Vl. total' },
    ];
    const cabecalho = () => {
      const y = doc.y;
      doc.fillColor('#444').font('Helvetica-Bold').fontSize(7.5);
      for (const c of colunas) doc.text(c.t, c.x, y, { width: c.w, lineBreak: false });
      doc.y = y + 11;
    };
    cabecalho();
    doc.font('Helvetica').fontSize(8).fillColor('#000');
    for (const item of nota.itens) {
      if (doc.y > 780) {
        doc.addPage();
        cabecalho();
        doc.font('Helvetica').fontSize(8).fillColor('#000');
      }
      const y = doc.y;
      const altura = doc.heightOfString(item.descricao, { width: colunas[1].w });
      const valores = [item.codigo, item.descricao, item.ncm ?? '', item.unidade ?? '', String(item.quantidade).replace('.', ','), moeda(item.valorUnitario), moeda(item.valorTotal)];
      colunas.forEach((c, i) => doc.text(valores[i], c.x, y, { width: c.w, align: i >= 4 ? 'right' : 'left', lineBreak: i === 1 }));
      doc.y = y + Math.max(altura, 10) + 3;
    }
    if (nota.itens.length === 0) doc.fillColor('#666').text('Sem itens no XML.');
    doc.end();
  });
}
