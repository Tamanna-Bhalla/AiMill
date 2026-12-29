
import { buffer } from 'node:stream/consumers';
import { ZipFile } from 'yazl';
import type { ComparedOffer, SourcingComparison } from './sourcing-comparison.js';

type Cell = string | number;
const metrics: [string,(quote: ComparedOffer) => Cell][] = [
  ['Quantity offered',q => q.quantity],
  ['Delivery days',q => q.days],
  ['On-time deliveries (%)',q => q.reliability],
  ['Landed cost (Rs)',q => q.landed_paise / 100],
  ['Freight (Rs)',q => q.freight_paise / 100],
  ['Landed per piece (Rs)',q => q.per_unit_paise / 100],
  ['GST at 18% (Rs)',q => q.gst_paise / 100],
  ['Total including GST (Rs)',q => q.total_paise / 100],
  ['Score',q => q.points],
  ['Quotation version',q => q.version],
  ['Unmet conditions',q => q.unmet.join(' · ') || 'None'],
];

const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relationshipNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const xmlHeader = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
function xml(text: string) {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g,'')
    .replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
}

export async function comparisonXlsx(report: SourcingComparison) {
  const archive = new ZipFile();
  const add = (name: string,value: string) => archive.addBuffer(Buffer.from(xmlHeader + value),name);
  const sheetType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml';
  add('[Content_Types].xml',`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>
    <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
    <Override PartName="/xl/worksheets/comparison.xml" ContentType="${sheetType}"/>
    <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`);
  const relationship = (body: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
  add('_rels/.rels',relationship(`<Relationship Id="rId1" Type="${relationshipNs}/officeDocument" Target="xl/workbook.xml"/>`));
  add('xl/workbook.xml',`<workbook xmlns="${sheetNs}" xmlns:r="${relationshipNs}">
    <sheets><sheet name="Comparison" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  add('xl/_rels/workbook.xml.rels',relationship(`<Relationship Id="rId1" Type="${relationshipNs}/worksheet" Target="worksheets/comparison.xml"/>
    <Relationship Id="rId2" Type="${relationshipNs}/styles" Target="styles.xml"/>`));
  add('xl/styles.xml',`<styleSheet xmlns="${sheetNs}">
    <fonts count="2"><font><sz val="10"/><name val="Calibri"/></font><font><b/><sz val="10"/><name val="Calibri"/></font></fonts>
    <fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
      <fill><patternFill patternType="solid"><fgColor rgb="FFE5F4EA"/><bgColor indexed="64"/></patternFill></fill></fills>
    <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
    <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
    <cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
      <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFill="1" applyFont="1"/>
      <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs>
    <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);

  const data: Cell[][] = [[report.reference,report.title],['Requested pieces',report.quantity],[],
    ['Terms',...report.quotes.map(q => q.supplier)],...metrics.map(([label,value]) => [label,...report.quotes.map(value)]),
    ['Best value',report.quotes.find(q => q.id === report.best_value_id)?.supplier ?? 'None']];
  const rows = data.map((row,i) => {
    const style = i === 0 || i === 3 ? ' s="1"' : i === data.length-2 ? ' s="2"' : '';
    const height = i === data.length-2 ? ' ht="54" customHeight="1"' : '';
    const content = row.map(value => typeof value === 'number' ?
      `<c${style}><v>${value}</v></c>` : `<c${style} t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`).join('');
    return `<row r="${i+1}"${height}>${content}</row>`;
  }).join('');
  add('xl/worksheets/comparison.xml',`<worksheet xmlns="${sheetNs}"><sheetViews><sheetView workbookViewId="0">
    <pane xSplit="1" ySplit="4" topLeftCell="B5" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>
    <cols><col min="1" max="1" width="27" customWidth="1"/><col min="2" max="${Math.max(2,report.quotes.length+1)}" width="32" customWidth="1"/></cols>
    <sheetData>${rows}</sheetData></worksheet>`);
  archive.end();
  return buffer(archive.outputStream);
}

const rs = new Intl.NumberFormat('en-IN',{ maximumFractionDigits: 2 });
function wrapped(text: string) {
  return text.replaceAll(/\s+/g,' ').match(/.{1,82}(?:\s|$)|.{1,82}/g)?.map(line => line.trimEnd()) ?? [''];
}

function pdfText(value: string) {
  const printable = value.replaceAll(/[^\x20-\x7e\xa0-\xff]/g,'?');
  return '<' + Buffer.from(printable,'latin1').toString('hex') + '>';
}

export function comparisonPdf(report: SourcingComparison) {
  const heading = ['Supplier quotation comparison',...wrapped(report.reference + ' | ' + report.title),
    report.quantity + ' pieces requested | Required within ' + report.required_days + ' days',''];
  const blocks = report.quotes.map(q => [
    ...wrapped(q.supplier + (q.id === report.best_value_id ? ' | Best value' : '')),
    ...metrics.flatMap(([label,value]) => wrapped(label + ': ' + (typeof value(q) === 'number' ? rs.format(Number(value(q))) : value(q)))),
    '',
  ]);
  const pages: string[][] = [[...heading]];
  for (const block of blocks.length ? blocks : [['No suppliers answered.']]) {
    if (pages.at(-1)!.length + block.length > 46) pages.push([...heading]);
    pages.at(-1)!.push(...block);
  }
  const pageRefs = pages.map((_,i) => (4 + i * 2) + ' 0 R').join(' ');
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count ' + pages.length + ' /Kids [' + pageRefs + '] >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>'];
  pages.forEach((lines,i) => {
    const index = 4+i*2;
    const text = lines.map((line,j) => `BT /F1 ${j === 0 ? 16 : 10} Tf 1 0 0 1 42 ${786 - 16*j} Tm ${pdfText(line)} Tj ET`).join('\n');
    const header = '0.08 0.24 0.19 rg\n';
    const footer = `\nBT /F1 9 Tf 1 0 0 1 42 36 Tm ${pdfText('ShopSherpa | ' + (i+1) + ' / ' + pages.length)} Tj ET`;
    const stream = header + text + footer;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >>
      /Contents ${index+1} 0 R >>`,`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
  });

  let doc = '%PDF-1.4\n';
  const offsets = objects.map((object,i) => {
    const offset = doc.length;
    doc += `${i+1} 0 obj\n${object}\nendobj\n`;
    return String(offset).padStart(10,'0') + ' 00000 n \n';
  });
  const start = doc.length;
  return Buffer.from(doc + `xref\n0 ${offsets.length+1}\n0000000000 65535 f \n${offsets.join('')}` +
    `trailer\n<< /Size ${offsets.length+1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`, 'ascii');
}
