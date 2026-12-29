import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { z } from 'zod';
import { CommerceError } from './catalogue.js';
import { csvCells, fields, required, rowSchema, type feedInput } from './feed-format.js';
import { readFeedTable, type FeedFormat } from './feed-documents.js';
import { applyFeedOffers, lockInventory, type FeedOffer } from './feed-offers.js';

type FeedInput = z.infer<typeof feedInput>;
export type FeedMode = FeedInput['mode'];
export type ColumnMapping = NonNullable<FeedInput['mapping']>;
type ImportOptions = Omit<FeedInput, 'csv'> & { source?: string; confirmedMapping?: boolean; fallbackPins?: string | null; format?: FeedFormat };
export type RowError = { row: number; sku: string; field: string; reason: string };
export type FeedStatus = 'published' | 'stopped' | 'test' | 'failed';
export interface FeedReport {
  row_count: number;
  accepted: number;
  updated: number;
  ignored_older: number;
  held: number;
  rejected: RowError[];
  preview: boolean;
  status: FeedStatus;
  duplicate?: boolean;
  run_id?: string;
  checked_at?: string;
  code?: string;
  message?: string;
}

interface OfferVersion {
  sku: string;
  price_paise: number;
  mrp_paise: number | null;
  stock_as_of: Date;
}

interface PriorRun {
  id: string;
  fingerprint: string;
  row_count: number;
  result: FeedReport & { snapshot_time?: number };
}

export async function saveFeedRun(client: pg.PoolClient, org: string, source: string, mode: FeedMode, fingerprint: string,
  report: FeedReport, now: Date, raw: Buffer | null, snapshotTime?: number, format: FeedFormat = 'csv') {
  const run = { ...report, run_id: randomUUID(), checked_at: now.toISOString() };
  await client.query(`INSERT INTO feed_run (id,organization_id,source_key,fingerprint,mode,row_count,result,status,started_at,checked_at,raw_file,format)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9,$10,$11)`, [
    run.run_id, org, source, fingerprint, mode, run.row_count, { ...run, snapshot_time: snapshotTime }, run.status, now, raw, format,
  ]);
  return run;
}

type MerchantDefaults = {pin_min:string;pin_max:string;charge_paise:number;free_from_paise:number|null;days:number;return_policy:string};
function normalizeRow(row: z.infer<typeof rowSchema>, line: number, defaults?: MerchantDefaults): FeedOffer {
  const [pin_min, pin_max] = row.pin_codes;
  const suggested = row.power_w===undefined ? Number(row.title.match(/\b([1-9]\d{1,3})\s*(?:watts?|w)\b/i)?.[1]) : NaN;
  return {
    line, sku: row.sku, title: row.title, category: row.category, label: row.variant, power_w: row.power_w ?? (Number.isFinite(suggested) ? suggested : null),
    power_confirmed: row.power_w!==undefined || !Number.isFinite(suggested),brand:row.brand,model:row.model,
    gtin:row.gtin,country_of_origin:row.country_of_origin,
    price_paise: row.price, stock: row.stock, pin_min, pin_max, delivery_paise: row.delivery_paise ?? defaults?.charge_paise ?? 0,
    free_delivery_from_paise: row.free_delivery_from ?? defaults?.free_from_paise ?? null,
    delivery_days: row.delivery_days ?? defaults?.days ?? 2, return_policy: row.return_policy ?? defaults?.return_policy ?? 'Contact the merchant for return terms',
    description: row.description ?? null, mrp_paise: row.mrp ?? null,
    updated_at: row.updated_at.toISOString(),
  };
}

export function importFeed(client: pg.PoolClient, org: string, input: FeedInput, now: Date) {
  const { csv, ...options } = input;
  return importFeedFile(client, org, Buffer.from(csv), options, now);
}

export async function importFeedFile(client: pg.PoolClient, org: string, raw: Buffer, input: ImportOptions, now: Date) {
  const {rows:[merchant]}=await client.query<{state:string;delivery:MerchantDefaults|null}>(
    'SELECT state,delivery FROM merchant_profile WHERE organization_id=$1',[org]);
  if (!input.preview && merchant && merchant.state!=='active') {
    throw new CommerceError(409,'MERCHANT_INACTIVE','Get the storefront approved and active before publishing a feed.');
  }
  const defaults=merchant?.delivery ?? undefined;
  if (!input.fallbackPins && defaults) input={...input,fallbackPins:defaults.pin_min+'-'+defaults.pin_max};
  const source = input.source ?? 'direct';
  const format = input.format ?? 'csv';
  const { heads, records } = await readFeedTable(raw, format);
  const columns = new Map(fields.map(field => [field, heads.indexOf(input.mapping?.[field as keyof ColumnMapping] ??
    (input.confirmedMapping ? '' : field))]));
  const mapped = [...columns.values()].filter(index => index >= 0);
  if (required.some(field => columns.get(field) === -1 && (field !== 'pin_codes' || !input.fallbackPins)) ||
      mapped.length !== new Set(mapped).size || Object.keys(input.mapping ?? {}).some(field => columns.get(field) === -1)) {
    throw new CommerceError(400, 'INVALID_MAPPING', 'Map each required field to a CSV header.');
  }
  const formatSuffix = format === 'csv' ? [] : [format];
  const fingerprint = createHash('sha256').update(JSON.stringify([[...columns], input.mode, input.fallbackPins, ...formatSuffix])).update(raw).digest('hex');
  const report: FeedReport = { row_count: records.length, accepted: 0, updated: 0, ignored_older: 0, held: 0,
    preview: input.preview, rejected: [], status: input.preview ? 'test' : 'published' };
  let baseline: PriorRun | undefined;
  if (!input.preview) {
    await lockInventory(client, org);
    const { rows: [previous] } = await client.query<PriorRun>(`SELECT id,fingerprint,row_count,result FROM feed_run
      WHERE fingerprint=$3 AND id IN (
        (SELECT id FROM feed_run WHERE source_key=$1 AND mode=$2 AND status IN ('published','stopped')
          ORDER BY run_number DESC LIMIT 1),
        (SELECT id FROM feed_run WHERE source_key=$1 AND mode=$2 AND status='published' ORDER BY run_number DESC LIMIT 1)
      ) ORDER BY run_number DESC LIMIT 1`, [source, input.mode, fingerprint]);
    if (previous) {
      await client.query('UPDATE feed_run SET checked_at=$1 WHERE id=$2', [now, previous.id]);
      return { ...previous.result, checked_at: now.toISOString(), duplicate: true, updated: 0 };
    }
    if (input.mode === 'full') {
      const { rows } = await client.query<PriorRun>(`SELECT id,fingerprint,row_count,result FROM feed_run
        WHERE source_key=$1 AND mode='full' AND status='published' AND jsonb_array_length(result->'rejected')=0
        ORDER BY run_number DESC LIMIT 1`, [source]);
      baseline = rows[0];
      if (baseline && records.length * 10 <= baseline.row_count * 6) {
        return saveFeedRun(client, org, source, input.mode, fingerprint, { ...report, status: 'stopped',
          code: 'ROWS_DROPPED', message: `Stopped: ${records.length.toLocaleString('en-IN')} rows instead of ${baseline.row_count.toLocaleString('en-IN')}. Nothing was changed.`,
        }, now, raw, undefined, format);
      }
    }
  }
  if (!records.length) throw new CommerceError(400, 'INVALID_CSV', 'Provide at least one data row.');

  const seen = new Set<string>();
  const valid: FeedOffer[] = [];
  for (const record of records) {
    const sku = record.values[columns.get('sku')!]?.trim() ?? '';
    if (record.values.length !== heads.length || seen.has(sku)) {
      report.rejected.push({ row: record.line, sku, field: seen.has(sku) ? 'sku' : 'row',
        reason: seen.has(sku) ? 'Duplicate SKU' : 'Wrong number of columns' });
      continue;
    }
    seen.add(sku);
    const data = Object.fromEntries([...columns].map(([field, index]) => [field, record.values[index]?.trim() || undefined]));
    data.pin_codes ??= input.fallbackPins ?? undefined;
    const row = rowSchema.safeParse(data);
    if (!row.success) {
      const issue = row.error.issues[0];
      report.rejected.push({ row: record.line, sku, field: String(issue.path[0] ?? 'row'), reason: issue.message });
    } else if (row.data.updated_at > now) {
      report.rejected.push({ row: record.line, sku, field: 'updated_at', reason: 'Stock timestamp is in the future' });
    } else {
      valid.push(normalizeRow(row.data, record.line,defaults));
    }
  }
  report.accepted = valid.length;
  if (input.preview) return saveFeedRun(client, org, source, input.mode, fingerprint, report, now, raw, undefined, format);

  const { rows: existing } = await client.query<OfferVersion>(
    'SELECT sku,price_paise,mrp_paise,stock_as_of FROM offer WHERE sku=ANY($1::text[]) ORDER BY id FOR UPDATE',
    [valid.map(row => row.sku)]);
  const bySku = new Map(existing.map(row => [row.sku, row]));
  const held: { sku: string; base_price_paise: number; candidate: FeedOffer }[] = [];
  const changed = [];
  let latest = 0;
  for (const row of valid) {
    const observed = Date.parse(row.updated_at);
    latest = Math.max(latest, observed);
    const old = bySku.get(row.sku);
    row.mrp_paise ??= old?.mrp_paise ?? null;
    if (old && old.stock_as_of.getTime() >= observed) {
      report.ignored_older++;
    } else if (row.mrp_paise !== null && row.price_paise > row.mrp_paise) {
      report.rejected.push({ row: row.line, sku: row.sku, field: 'price', reason: 'Price exceeds MRP' });
      report.accepted--;
    } else if (old && Math.abs(row.price_paise - old.price_paise) * 2 > old.price_paise) {
      held.push({ sku: row.sku, base_price_paise: old.price_paise, candidate: row });
    } else {
      changed.push(row);
    }
  }
  report.accepted -= held.length;
  report.held = held.length;
  await applyFeedOffers(client, org, changed, source, input.mode === 'full');
  report.updated = changed.length;
  if (input.mode === 'full' && !report.rejected.length && latest >= Number(baseline?.result.snapshot_time ?? 0)) {
    await client.query('UPDATE offer SET missing_runs=0 WHERE feed_source=$1 AND sku=ANY($2::text[]) AND missing_runs>0',
      [source, [...seen]]);
    const changedByAbsence = await client.query(`UPDATE offer SET missing_runs=missing_runs+1,
      stock=CASE WHEN missing_runs=1 THEN 0 ELSE stock END
      WHERE feed_source=$1 AND NOT (sku=ANY($2::text[])) AND stock_as_of<=$3 AND stock_changed_at<=$3 AND missing_runs<2
      RETURNING (missing_runs=2)::int AS zeroed`, [source, [...seen], new Date(latest)]);
    report.updated += changedByAbsence.rows.reduce((sum, row) => sum + row.zeroed, 0);
  }
  const run = await saveFeedRun(client, org, source, input.mode, fingerprint, report, now, raw, latest, format);
  if (held.length) {
    await client.query(`INSERT INTO feed_price_hold (organization_id,run_id,sku,base_price_paise,candidate)
      SELECT $1,$2,sku,base_price_paise,candidate FROM jsonb_to_recordset($3::jsonb)
      AS x(sku text,base_price_paise int,candidate jsonb)`, [org, run.run_id, JSON.stringify(held)]);
  }
  return run;
}

export async function downloadFeedErrors(client: pg.PoolClient, id: string) {
  const { rows: [run] } = await client.query<{ result: FeedReport; raw_file: Buffer | null; format: FeedFormat }>(
    'SELECT result,raw_file,format FROM feed_run WHERE id=$1', [id]);
  if (!run?.raw_file || !run.result.rejected.length) throw new CommerceError(404, 'FEED_ERRORS_NOT_FOUND', 'No error file is available.');
  const { header, records } = await readFeedTable(run.raw_file, run.format);
  const cellsByLine = new Map(records.map(record => [record.line, record.values]));
  const width = run.result.rejected.reduce((max, error) => Math.max(max, cellsByLine.get(error.row)?.length ?? 0), header.length);
  const headings = Array.from({ length: width }, (_, i) => header[i] ?? 'Extra column ' + (i + 1));
  const lines = [csvCells(['row_number', ...headings, 'field', 'error_reason'])];
  for (const error of run.result.rejected) {
    const original = cellsByLine.get(error.row) ?? [];
    const cells = Array.from({ length: width }, (_, i) => original[i] ?? '');
    lines.push(csvCells([String(error.row), ...cells, error.field, error.reason]));
  }
  return lines.join('\r\n') + '\r\n';
}

export async function confirmPrice(client: pg.PoolClient, org: string, id: string, now: Date) {
  await lockInventory(client, org);
  const { rows: [hold] } = await client.query<{
    source_key: string; mode: FeedMode; sku: string; base_price_paise: number; candidate: FeedOffer; confirmed_at: Date | null;
  }>(`SELECT r.source_key,r.mode,h.sku,h.base_price_paise,h.candidate,h.confirmed_at
    FROM feed_price_hold h JOIN feed_run r ON (r.organization_id,r.id)=(h.organization_id,h.run_id) WHERE h.id=$1`, [id]);
  if (!hold) throw new CommerceError(404, 'PRICE_HOLD_NOT_FOUND', 'Price change not found.');
  if (hold.confirmed_at) return { sku: hold.sku, confirmed_at: hold.confirmed_at };
  const { rows: [offer] } = await client.query<OfferVersion>('SELECT sku,price_paise,stock_as_of FROM offer WHERE sku=$1 FOR UPDATE', [hold.sku]);
  if (!offer || offer.stock_as_of.getTime() >= Date.parse(hold.candidate.updated_at) || offer.price_paise !== hold.base_price_paise) {
    throw new CommerceError(409, 'PRICE_HOLD_STALE', 'Newer inventory has replaced this price change.');
  }
  await applyFeedOffers(client, org, [hold.candidate], hold.source_key, hold.mode === 'full');
  await client.query('UPDATE feed_price_hold SET confirmed_at=$1 WHERE id=$2', [now,id]);
  return { sku: hold.sku, confirmed_at: now };
}
