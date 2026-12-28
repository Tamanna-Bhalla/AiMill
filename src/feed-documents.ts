import { CommerceError } from './catalogue.js';
import { decodeFeedText, FEED_MAX_BYTES, FEED_MAX_ROWS, feedTable, tableRows } from './feed-format.js';
import { workbookRows } from './xlsx-feed.js';

export const feedFormats = ['csv','xlsx','json'] as const;
export type FeedFormat = typeof feedFormats[number];

function jsonRows(raw: Buffer) {
  let content: unknown;
  const text = decodeFeedText(raw);
  const invalid = () => new CommerceError(422, 'INVALID_FEED_JSON', 'Use a JSON array of rows with text, number, or null values.');
  try { content = JSON.parse(text); } catch { throw invalid(); }
  if (!Array.isArray(content) || !content.length || content.length > FEED_MAX_ROWS) throw invalid();
  const columns = new Set<string>();
  for (const row of content) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw invalid();
    for (const [column,value] of Object.entries(row)) {
      if (value !== null && typeof value !== 'string' && !(typeof value === 'number' && Number.isFinite(value))) throw invalid();
      columns.add(column);
      if (columns.size > 128) throw invalid();
    }
  }
  const headers = [...columns];
  return [{ line: 0, values: headers }, ...content.map((row, index) => ({ line: index + 1,
    values: headers.map(header => Object.hasOwn(row, header) ? String(row[header] ?? '') : ''),
  }))];
}

export async function readFeedTable(raw: Buffer, format: FeedFormat) {
  if (raw.length > FEED_MAX_BYTES) throw new CommerceError(413, 'FEED_TOO_LARGE', 'Feed files are limited to 10 MB.');
  if (format === 'csv') return feedTable(raw);
  return tableRows(format === 'xlsx' ? await workbookRows(raw) : jsonRows(raw));
}
