import { z } from 'zod';
import { categories, CommerceError } from './catalogue.js';
import { indiaDate } from './pricing.js';

export const buyerPin = z.string().regex(/^[1-9]\d{5}$/);
export const powerWatts = z.number().int().min(1).max(10000);
export const landedLimit = z.number().int().min(1).max(11000000);

export interface QueryFilters {
  q?: string;
  category?: typeof categories[number];
  deliver_to?: string;
  deliver_by?: string;
  power_w?: number;
  max_landed_paise?: number;
}

const understood = z.object({
  category: z.enum(categories).optional(), deliver_to: buyerPin.optional(), deliver_by: z.iso.date().optional(),
  power_w: powerWatts.optional(), max_landed_paise: landedLimit.optional(),
}).strict();

export const modelReply = understood.extend({ clarify: z.enum(['category','power_w','deliver_to']).optional() }).strict();
export const interpretInput = z.object({
  query: z.string().trim().min(2).max(300),
  pin_code: buyerPin.optional(),
}).strict();

const weekdays = ['sunday','monday','tuesday','wednesday','thursday','friday','saturday'];
const categoryTerms: Record<typeof categories[number], RegExp> = {
  mixer_grinder: /\b(?:mixer(?:[\s-]+grinders?)?|mixers|grinders?)\b/gi,
  kettle: /\bkettles?\b/gi,
  home: /\bhome(?:\s+appliances?)?\b/gi,
};
const filler = new Set(['a','an','the','i','need','want','please','find','show','me','for','my','some','to','in','at',
  'and','with','can','you','buy','looking','something','delivered','delivery','arrives','rupees','rs','inr','pin','code']);

export function buyerWords(text: string) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  return [...new Set(words.filter(word => !filler.has(word)))].slice(0, 16);
}

export function nextWeekday(today: string, weekday: string) {
  const day = new Date(today + 'T00:00:00Z');
  const target = weekdays.indexOf(weekday.toLowerCase());
  const offset = (target - day.getUTCDay() + 7) % 7 || 7;
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}

function paise(amount: string) {
  const [rupees, fraction = ''] = amount.replaceAll(',', '').split('.');
  return Number(rupees) * 100 + Number(fraction.padEnd(2, '0'));
}

export function scanBuyerQuery(query: string, asOf: Date, defaultPin?: string) {
  let rest = query;
  const today = indiaDate(asOf);
  const filters: QueryFilters = {};
  function take(pattern: RegExp, apply: (value: string) => void) {
    const match = rest.match(pattern);
    if (!match) return;
    apply(match[1]);
    rest = rest.replace(match[0], ' ');
  }

  take(/\b(?:under|below|less than|up to|max(?:imum)?(?: of)?|budget(?: is| of)?)\s*(?:(?:₹|rs\.?|inr)\s*)?([\d,]+(?:\.\d{1,2})?)\b/i,
    value => { filters.max_landed_paise = paise(value); });
  if (filters.max_landed_paise === undefined) {
    take(/\bfor\s+([\d,]+(?:\.\d{1,2})?)\s*(?:rupees|inr)\b/i,
      value => { filters.max_landed_paise = paise(value); });
  }
  take(/\b(\d+)\s*[- ]?\s*(?:watts?|w)\b/i, value => { filters.power_w = Number(value); });
  take(/\b(?:by|before|on)\s+(\d{4}-\d{2}-\d{2})\b/i, value => { filters.deliver_by = value; });
  if (!filters.deliver_by) {
    take(/\b(?:by|before|on)\s+(?:next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i,
      value => { filters.deliver_by = nextWeekday(today, value); });
  }
  take(/\b(?:pin(?:\s+code)?\s*[:=]?\s*)?([1-9]\d{5})\b/i, value => { filters.deliver_to = value; });
  const matched = categories.filter(category => new RegExp(categoryTerms[category].source, 'i').test(rest));
  if (matched.length === 1) {
    filters.category = matched[0];
    rest = rest.replace(categoryTerms[matched[0]], ' ');
  }
  if (defaultPin) filters.deliver_to ??= defaultPin;
  const valid = understood.safeParse(filters);
  if (!valid.success) throw new CommerceError(422, 'INVALID_SEARCH_FILTER', 'The request contains a filter outside the supported range.');
  const remaining = buyerWords(rest);
  const fallback = (remaining.length ? remaining : buyerWords(query)).join(' ').slice(0,150) || undefined;
  return { today, filters: valid.data as QueryFilters, remaining, fallback };
}
