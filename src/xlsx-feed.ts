import { posix } from 'node:path';
import { SaxesParser, type SaxesTagNS } from 'saxes';
import yauzl from 'yauzl';
import { CommerceError } from './catalogue.js';
import { decodeFeedText, FEED_MAX_ROWS, type CsvRow } from './feed-format.js';

const workbookLimit = 64 * 1024 * 1024;
const workbookPath = 'xl/workbook.xml';
const invalid = () => new CommerceError(422, 'INVALID_WORKBOOK', 'Use an XLSX workbook with a header and data on its first sheet.');

function workbookParts(raw: Buffer) {
  return new Promise<Map<string, Buffer>>((resolve, reject) => {
    yauzl.fromBuffer(raw, { lazyEntries: true, validateEntrySizes: true }, (error, archive) => {
      if (error || !archive) return reject(invalid());
      const parts = new Map<string, Buffer>();
      let declared = 0;
      let inflated = 0;
      const tooBig = () => new CommerceError(413, 'WORKBOOK_TOO_LARGE', 'Expanded workbook contents exceed the upload limit.');
      const fail = (problem: Error) => { archive.close(); reject(problem); };
      if (archive.entryCount > 256) return fail(tooBig());
      archive.once('error', () => fail(invalid()));
      archive.once('end', () => resolve(parts));
      archive.on('entry', entry => {
        declared += entry.uncompressedSize;
        if (declared > workbookLimit) return fail(tooBig());
        const keep = entry.fileName.startsWith('xl/') && /\.(xml|rels)$/.test(entry.fileName);
        if (keep && parts.has(entry.fileName)) return fail(invalid());
        archive.openReadStream(entry, (problem, stream) => {
          if (problem || !stream) return fail(invalid());
          const chunks: Buffer[] = [];
          stream.on('error', () => fail(invalid()));
          stream.on('data', (chunk: Buffer) => {
            inflated += chunk.length;
            if (inflated > workbookLimit) {
              stream.destroy();
              fail(tooBig());
            } else if (keep) chunks.push(chunk);
          });
          stream.once('end', () => {
            if (keep) parts.set(entry.fileName, Buffer.concat(chunks));
            archive.readEntry();
          });
        });
      });
      archive.readEntry();
    });
  });
}

const attr = (tag: SaxesTagNS, name: string) => Object.values(tag.attributes).find(value => value.local === name)?.value;

function readXml(part: Buffer | undefined, open: (tag: SaxesTagNS) => void,
  close?: (tag: SaxesTagNS) => void, text?: (value: string) => void) {
  if (!part) throw invalid();
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => { throw invalid(); });
  parser.on('opentag', open);
  if (close) parser.on('closetag', close);
  if (text) {
    parser.on('text', text);
    parser.on('cdata', text);
  }
  try { parser.write(decodeFeedText(part)).close(); }
  catch (error) { throw error instanceof CommerceError ? error : invalid(); }
}

interface WorkbookLayout {
  worksheet: string; strings?: string; styles?: string; date1904: boolean;
}

function layout(parts: Map<string, Buffer>): WorkbookLayout {
  let firstId: string | undefined;
  let date1904 = false;
  readXml(parts.get(workbookPath), tag => {
    if (tag.local === 'sheet' && !firstId) firstId = attr(tag, 'id');
    if (tag.local === 'workbookPr') date1904 = ['1','true'].includes(attr(tag, 'date1904') ?? '');
  });
  if (!firstId) throw invalid();

  let worksheet: string | undefined;
  let strings: string | undefined;
  let styles: string | undefined;
  readXml(parts.get('xl/_rels/workbook.xml.rels'), tag => {
    if (tag.local !== 'Relationship' || attr(tag,'TargetMode') === 'External') return;
    const target = attr(tag,'Target');
    if (!target) return;
    const path = target.startsWith('/') ? posix.normalize(target.slice(1)) : posix.normalize(posix.join('xl', target));
    if (!path.startsWith('xl/') || !path.endsWith('.xml')) return;
    const type = attr(tag,'Type')?.split('/').at(-1);
    if (type === 'worksheet' && attr(tag,'Id') === firstId) worksheet = path;
    else if (type === 'sharedStrings') strings = path;
    else if (type === 'styles') styles = path;
  });
  if (!worksheet) throw invalid();
  return { worksheet, strings, styles, date1904 };
}

function sharedStrings(part: Buffer | undefined) {
  if (!part) return [];
  const strings: string[] = [];
  let capture = false;
  let phonetic = false;
  let value = '';
  readXml(part, tag => {
    if (tag.local === 'si') value = '';
    if (tag.local === 'rPh') phonetic = true;
    if (tag.local === 't' && !phonetic) capture = true;
  }, tag => {
    if (tag.local === 't') capture = false;
    if (tag.local === 'rPh') phonetic = false;
    if (tag.local === 'si') strings.push(value);
  }, text => { if (capture) value += text; });
  return strings;
}

function dateStyles(part: Buffer | undefined) {
  if (!part) return new Set<number>();
  const custom = new Set<number>();
  const dateIds = new Set<number>();
  let cellFormats = false;
  let index = 0;
  readXml(part, tag => {
    const id = Number(attr(tag,'numFmtId'));
    if (tag.local === 'numFmt') {
      const code = (attr(tag,'formatCode') ?? '').replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
      if (/[ydhms]/i.test(code) && code.toLowerCase() !== 'general') custom.add(id);
    }
    if (tag.local === 'cellXfs') cellFormats = true;
    if (tag.local === 'xf' && cellFormats) {
      if ((id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) ||
          (id >= 50 && id <= 58) || custom.has(id)) dateIds.add(index);
      index++;
    }
  }, tag => { if (tag.local === 'cellXfs') cellFormats = false; });
  return dateIds;
}

function serialDate(raw: string, date1904: boolean) {
  if (!raw.trim()) return '';
  const day = Number(raw);
  const epoch = date1904 ? Date.UTC(1904,0,1) : Date.UTC(1899,11,day < 60 ? 31 : 30);
  const date = new Date(epoch + Math.round(day * 86400000));
  return Number.isFinite(date.getTime()) && day >= 0 ? date.toISOString() : raw;
}

function columnIndex(reference: string | undefined, fallback: number) {
  if (!reference) return fallback;
  const letters = reference.match(/^[A-Z]{1,3}(?=[0-9]+$)/)?.[0];
  if (!letters) throw invalid();
  return [...letters].reduce((column, letter) => column * 26 + letter.charCodeAt(0) - 64, 0) - 1;
}

export async function workbookRows(raw: Buffer) {
  const parts = await workbookParts(raw);
  const book = layout(parts);
  const strings = sharedStrings(parts.get(book.strings ?? 'xl/sharedStrings.xml'));
  const dates = dateStyles(parts.get(book.styles ?? 'xl/styles.xml'));
  const rows: CsvRow[] = [];
  let line = 0;
  let values: string[] = [];
  let lastColumn = 0;
  let cell: { index: number; type?: string; style: number; value: string; formula: boolean } | undefined;
  let reading = false;
  readXml(parts.get(book.worksheet), tag => {
    if (tag.local === 'row') {
      const next = Number(attr(tag,'r') ?? line + 1);
      if (!Number.isSafeInteger(next) || next <= line || next > FEED_MAX_ROWS + 1) {
        throw new CommerceError(422, 'WORKBOOK_DIMENSIONS', 'Use 50,000 rows and 128 columns or fewer.');
      }
      line = next;
      values = [];
      lastColumn = 0;
    }
    if (tag.local === 'c') {
      const index = columnIndex(attr(tag,'r'), lastColumn);
      if (index >= 128) throw new CommerceError(422, 'WORKBOOK_DIMENSIONS', 'Use 128 columns or fewer.');
      lastColumn = index + 1;
      cell = { index, type: attr(tag,'t'), style: Number(attr(tag,'s') ?? 0), value: '', formula: false };
    }
    if (cell && tag.local === 'f') cell.formula = true;
    if (cell && (tag.local === 'v' || tag.local === 't')) reading = true;
  }, tag => {
    if (tag.local === 'v' || tag.local === 't') reading = false;
    if (tag.local === 'c' && cell) {
      let value = cell.formula ? '' : cell.value;
      if (value && cell.type === 's') value = strings[Number(value)] ?? '';
      else if (value && (!cell.type || cell.type === 'n') && dates.has(cell.style)) value = serialDate(value, book.date1904);
      else if (value && cell.type === 'b') value = value === '1' ? 'TRUE' : 'FALSE';
      values[cell.index] = value;
      cell = undefined;
    }
    if (tag.local === 'row' && (line === 1 || values.some(value => value.trim()))) rows.push({ line, values });
  }, text => { if (cell && reading) cell.value += text; });
  if (rows[0]?.line !== 1) throw invalid();
  return rows.map(row => ({ ...row, values: Array.from({ length: Math.max(rows[0].values.length,row.values.length) },
    (_, i) => row.values[i] ?? '') }));
}
