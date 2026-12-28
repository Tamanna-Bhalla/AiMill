import { createHash } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';

export const categories = ['mixer_grinder', 'kettle', 'home'] as const;
const categoryNames: Record<string, typeof categories[number]> = {
  'mixer grinders': 'mixer_grinder',
  mixer_grinder: 'mixer_grinder',
  kettles: 'kettle',
  kettle: 'kettle',
  home: 'home',
};

export class CommerceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

const whole = (max: number) => z.string().regex(/^\d{1,9}$/).transform(Number).pipe(z.number().int().min(0).max(max));
const rupees = z.string().regex(/^\d{1,6}(\.\d{1,2})?$/, 'Enter a valid price in rupees')
  .transform(value => {
    const [wholePart, fraction = ''] = value.split('.');
    return Number(wholePart) * 100 + Number(fraction.padEnd(2, '0'));
  }).pipe(z.number().int().min(1, 'Price must be above 0').max(10000000));
const area = z.string().regex(/^[1-9]\d{5}(-[1-9]\d{5})?$/).transform(value => {
  const [first, last = first] = value.split('-');
  return [Number(first), Number(last)] as const;
}).refine(([first, last]) => first <= last, 'Invalid PIN range');

const rowSchema = z.object({
  sku: z.string().min(1).max(64),
  title: z.string().min(10).max(150),
  category: z.string().transform(value => categoryNames[value.toLowerCase()]).pipe(z.enum(categories)),
  variant: z.string().min(1).max(150),
  price: rupees,
  stock: whole(1000000),
  pin_codes: area,
  updated_at: z.iso.datetime({ offset: true }).transform(value => new Date(value)),
  power_w: whole(10000).optional(),
  delivery_paise: whole(1000000).optional(),
  delivery_days: whole(30).optional(),
  return_policy: z.string().min(1).max(500).optional(),
  mrp: rupees.optional(),
}).refine(row => row.mrp === undefined || row.price <= row.mrp, { path: ['price'], message: 'Price exceeds MRP' });

const fields = Object.keys(rowSchema.shape);
const required = ['sku', 'title', 'category', 'variant', 'price', 'stock', 'pin_codes', 'updated_at'];
export const feedInput = z.object({
  csv: z.string().min(1).max(950_000),
  mapping: z.partialRecord(z.enum(['sku', 'title', 'category', 'variant', 'price', 'stock', 'pin_codes', 'updated_at',
    'power_w', 'delivery_paise', 'delivery_days', 'return_policy', 'mrp']), z.string().min(1).max(150)).optional(),
  preview: z.boolean().default(true),
  mode: z.enum(['delta', 'full']).default('delta'),
}).strict();

type CsvRow = { line: number; values: string[] };
function parseCsv(csv: string): CsvRow[] {
  const source = csv.replace(/^\uFEFF/, '');
  const field = /("(?:[^"]|"")*"|[^",\r\n]*)(,|\r\n|\r|\n|$)/gy;
  const records: CsvRow[] = [];
  let values: string[] = [];
  let position = 0;
  let line = 1;
  let start = 1;
  while (position < source.length || values.length) {
    field.lastIndex = position;
    const match = field.exec(source);
    if (!match) throw new CommerceError(400, 'INVALID_CSV', `Malformed CSV on line ${line}.`);
    const [, cell, delimiter] = match;
    values.push((cell.startsWith('"') ? cell.slice(1, -1).replaceAll('""', '"') : cell).trim());
    position = field.lastIndex;
    line += (cell.match(/\r\n|\r|\n/g) ?? []).length;
    if (delimiter !== ',') {
      if (values.some(Boolean)) records.push({ line: start, values });
      values = [];
      start = ++line;
    }
  }
  return records;
}

export async function importFeed(client: pg.PoolClient, org: string, input: z.infer<typeof feedInput>, now: Date) {
  const [header, ...records] = parseCsv(input.csv);
  if (!header || !records.length || header.values.length !== new Set(header.values).size) {
    throw new CommerceError(400, 'INVALID_CSV', 'Provide a unique header and at least one data row.');
  }
  const columns = new Map(fields.map(field => [field, header.values.indexOf(input.mapping?.[field as keyof typeof input.mapping] ?? field)]));
  if (required.some(field => columns.get(field) === -1) ||
      Object.keys(input.mapping ?? {}).some(field => columns.get(field) === -1)) {
    throw new CommerceError(400, 'INVALID_MAPPING', 'Map each required field to a CSV header.');
  }
  const fingerprint = createHash('sha256').update(JSON.stringify([input.csv, [...columns], input.mode])).digest('hex');
  if (!input.preview) {
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [org]);
    const duplicate = await client.query('SELECT result FROM feed_run WHERE fingerprint=$1', [fingerprint]);
    if (duplicate.rowCount) return { ...duplicate.rows[0].result, duplicate: true };
  }

  const rejected: { row: number; sku: string; field: string; reason: string }[] = [];
  const valid: { line: number; row: z.infer<typeof rowSchema> }[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    const sku = record.values[columns.get('sku')!] ?? '';
    if (record.values.length !== header.values.length || seen.has(sku)) {
      rejected.push({ row: record.line, sku, field: seen.has(sku) ? 'sku' : 'row', reason: seen.has(sku) ? 'Duplicate SKU' : 'Wrong number of columns' });
      continue;
    }
    seen.add(sku);
    const row = rowSchema.safeParse(Object.fromEntries([...columns].map(([field, index]) => [field, record.values[index] || undefined])));
    if (!row.success) {
      const issue = row.error.issues[0];
      rejected.push({ row: record.line, sku, field: String(issue.path[0] ?? 'row'), reason: issue.message });
    } else if (row.data.updated_at > now) {
      rejected.push({ row: record.line, sku, field: 'updated_at', reason: 'Stock timestamp is in the future' });
    } else {
      valid.push({ line: record.line, row: row.data });
    }
  }
  const result = { row_count: records.length, accepted: valid.length, updated: 0, ignored_older: 0, preview: input.preview, rejected };
  if (input.preview) return result;

  const latest = valid.reduce((date, entry) => Math.max(date, entry.row.updated_at.getTime()), 0);
  if (input.mode === 'full') {
    const { rows: [last] } = await client.query(`SELECT row_count, (result->>'snapshot_time')::bigint AS snapshot_time
      FROM feed_run WHERE mode='full' AND jsonb_array_length(result->'rejected')=0
      ORDER BY snapshot_time DESC NULLS LAST, row_count DESC LIMIT 1`);
    if (last && records.length * 10 <= last.row_count * 6) {
      throw new CommerceError(409, 'SHORT_FULL_FEED', 'Fewer rows than expected. Existing offers were kept.');
    }
    if (latest < Number(last?.snapshot_time ?? 0)) return { ...result, ignored_older: valid.length };
  }

  for (const { row, line } of valid) {
    const { rows: [old] } = await client.query('SELECT price_paise, stock_as_of FROM offer WHERE sku=$1 FOR UPDATE', [row.sku]);
    if (old && old.stock_as_of >= row.updated_at) {
      result.ignored_older++;
      continue;
    }
    if (old && Math.abs(row.price - old.price_paise) * 2 > old.price_paise) {
      rejected.push({ row: line, sku: row.sku, field: 'price', reason: 'Price change over 50% requires confirmation' });
      result.accepted--;
      continue;
    }

    const { rows: [product] } = await client.query(`INSERT INTO product(organization_id, category, title)
      VALUES ($1,$2,$3) ON CONFLICT (organization_id,category,title) DO UPDATE SET title=excluded.title RETURNING id`,
      [org, row.category, row.title]);
    const { rows: [variant] } = await client.query(`INSERT INTO variant(organization_id,product_id,label,power_w)
      VALUES ($1,$2,$3,$4) ON CONFLICT (organization_id,product_id,label)
      DO UPDATE SET power_w=excluded.power_w RETURNING id`, [org, product.id, row.variant, row.power_w ?? null]);
    await client.query(`INSERT INTO offer (organization_id,variant_id,sku,price_paise,stock,pin_min,pin_max,
        delivery_paise,delivery_days,return_policy,updated_at,stock_as_of)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)
      ON CONFLICT (organization_id,sku) DO UPDATE SET variant_id=excluded.variant_id, price_paise=excluded.price_paise,
        stock=CASE WHEN excluded.updated_at > offer.stock_changed_at THEN excluded.stock ELSE offer.stock END,
        pin_min=excluded.pin_min, pin_max=excluded.pin_max, delivery_paise=excluded.delivery_paise,
        delivery_days=excluded.delivery_days, return_policy=excluded.return_policy, updated_at=excluded.updated_at,
        stock_as_of=excluded.stock_as_of, missing_runs=0`,
      [org, variant.id, row.sku, row.price, row.stock, ...row.pin_codes, row.delivery_paise ?? 0, row.delivery_days ?? 2,
        row.return_policy ?? 'Contact the merchant for return terms', row.updated_at]);
    result.updated++;
  }
  if (input.mode === 'full' && !rejected.length) {
    await client.query('UPDATE offer SET missing_runs=0 WHERE sku=ANY($1::text[]) AND missing_runs>0', [[...seen]]);
    await client.query(`UPDATE offer SET missing_runs=missing_runs+1,
      stock=CASE WHEN missing_runs>=1 THEN 0 ELSE stock END WHERE NOT (sku=ANY($1::text[])) AND stock_as_of<=$2`,
      [[...seen], new Date(latest)]);
  }
  await client.query('INSERT INTO feed_run (organization_id,fingerprint,mode,row_count,result) VALUES ($1,$2,$3,$4,$5)',
    [org, fingerprint, input.mode, records.length, { ...result, snapshot_time: latest }]);
  return result;
}

const pin = z.string().regex(/^[1-9]\d{5}$/);
export const searchInput = z.object({
  q: z.string().trim().min(1).max(150).optional(),
  category: z.enum(categories).optional(),
  deliver_to: pin.optional(),
  deliver_by: z.iso.date().optional(),
  power_w: z.coerce.number().int().min(1).max(10000).optional(),
  max_landed_paise: z.coerce.number().int().min(1).max(11000000).optional(),
}).strict();

export interface PublishedOffer {
  id: string;
  title: string;
  category: typeof categories[number];
  label: string;
  power_w: number | null;
  merchant: string;
  price_paise: number;
  stock: number;
  pin_min: number;
  pin_max: number;
  delivery_paise: number;
  delivery_days: number;
  return_policy: string;
  updated_at: Date;
  stock_as_of: Date;
}

export function arrivalDate(now: Date, days: number) {
  // All PINs in the slice use India Standard Time.
  return new Date(now.getTime() + (days * 24 + 5.5) * 3600000).toISOString().slice(0, 10);
}

export async function searchOffers(db: pg.Pool | pg.PoolClient, input: z.infer<typeof searchInput>, now: Date, allowed?: string[]) {
  if (input.category && allowed && !allowed.includes(input.category)) {
    throw new CommerceError(403, 'CATEGORY_NOT_ALLOWED', 'This agent cannot search that category.');
  }
  const keyword = input.q ? '%' + input.q.split(/\s+/).map(word => word.replace(/[\\%_]/g, '\\$&')).join('%') + '%' : null;
  const { rows } = await db.query<PublishedOffer>('SELECT * FROM catalogue_offers($1,$2,$3,$4,$5,$6)',
    [input.category ? [input.category] : allowed ?? null, keyword, input.deliver_to ?? null,
      input.max_landed_paise ?? null, input.power_w ?? null, now]);
  const hits = rows.map(row => ({
    offer_id: row.id, title: row.title, variant: row.label, merchant: row.merchant, category: row.category, power_w: row.power_w,
    landed_paise: row.price_paise + row.delivery_paise, arrival_date: arrivalDate(now, row.delivery_days),
    ...stockFreshness(now, row.stock_as_of),
  })).filter(hit => !input.deliver_by || hit.arrival_date <= input.deliver_by);
  const lowest = hits.reduce((cost, hit) => Math.min(cost, hit.landed_paise), Infinity);
  // All matched offers meet the structured attributes. Merchant reliability is neutral until measured.
  const ranked = hits.map(hit => ({
    ...hit, score: Math.round((50 + 25 * lowest / hit.landed_paise + 15 * hit.freshness_value + 10) * 10) / 10,
  }));
  return ranked.sort((a, b) => b.score - a.score || a.landed_paise - b.landed_paise || a.offer_id.localeCompare(b.offer_id)).slice(0, 50);
}

export function stockFreshness(now: Date, updated: Date) {
  const hours = (now.getTime() - updated.getTime()) / 3600000;
  if (hours <= 4) return { stock_status: 'fresh', freshness_value: 1, stock_message: null } as const;
  if (hours <= 24) return { stock_status: 'getting_old', freshness_value: 0.5, stock_message: 'Stock to be confirmed' } as const;
  return { stock_status: 'old', freshness_value: 0.2, stock_message: 'Older stock update' } as const;
}
