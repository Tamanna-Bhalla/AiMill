import type pg from 'pg';
import { z } from 'zod';

export const categories = ['mixer_grinder', 'kettle', 'home'] as const;
export class CommerceError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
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
