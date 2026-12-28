import { z } from 'zod';
import { categories, CommerceError } from './catalogue.js';

const categoryNames: Record<string, typeof categories[number]> = {
  'mixer grinders': 'mixer_grinder',
  mixer_grinder: 'mixer_grinder',
  kettles: 'kettle',
  kettle: 'kettle',
  home: 'home',
};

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

export const rowSchema = z.object({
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

export const fields = Object.keys(rowSchema.shape);
export const required = ['sku', 'title', 'category', 'variant', 'price', 'stock', 'pin_codes', 'updated_at'];
export const FEED_MAX_BYTES = 10 * 1024 * 1024;
export const feedInput = z.object({
  csv: z.string().min(1).max(FEED_MAX_BYTES),
  mapping: z.partialRecord(z.enum(['sku', 'title', 'category', 'variant', 'price', 'stock', 'pin_codes', 'updated_at',
    'power_w', 'delivery_paise', 'delivery_days', 'return_policy', 'mrp']), z.string().min(1).max(150)).optional(),
  preview: z.boolean().default(true),
  mode: z.enum(['delta', 'full']).default('delta'),
}).strict();

type CsvRow = { line: number; values: string[] };
export function parseCsv(csv: string): CsvRow[] {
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
