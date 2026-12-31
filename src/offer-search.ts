import type pg from 'pg';
import { z } from 'zod';
import { categories, CommerceError, stockFreshness, type PublishedOffer } from './catalogue.js';
import { consumerPrice, servesPin } from './pricing.js';
import { RANKING_VERSION, rankOffers } from './ranking.js';
import { buyerPin, buyerWords, landedLimit, powerWatts } from './buyer-query.js';

const numberInput = (schema: z.ZodNumber) =>
  z.union([z.number(), z.string().regex(/^\d+$/).transform(Number)]).pipe(schema);

export const searchInput = z.object({
  q: z.string().trim().min(1).max(150).optional(),
  category: z.enum(categories).optional(),
  deliver_to: buyerPin.optional(),
  deliver_by: z.iso.date().optional(),
  power_w: numberInput(powerWatts).optional(),
  max_landed_paise: numberInput(landedLimit).optional(),
}).strict();
export type SearchInput = z.infer<typeof searchInput>;
type Field = keyof SearchInput;

const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const money = (amount: number) => rupees.format(amount / 100);
const calendar = new Intl.DateTimeFormat('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
const dateLabel = (date: string) => calendar.format(new Date(date + 'T00:00:00Z'));
const categoryNames = { mixer_grinder: 'Mixer grinders', kettle: 'Kettles', home: 'Home appliances' };
const filterNames: Record<Field, string> = {
  q: 'words', category: 'category', deliver_to: 'delivery PIN', deliver_by: 'arrival date', power_w: 'power', max_landed_paise: 'price limit',
};

export function searchChips(filters: SearchInput) {
  const labels = {
    q: filters.q,
    category: filters.category ? categoryNames[filters.category] : undefined,
    deliver_to: filters.deliver_to ? 'PIN ' + filters.deliver_to : undefined,
    deliver_by: filters.deliver_by ? 'By ' + dateLabel(filters.deliver_by) : undefined,
    power_w: filters.power_w ? filters.power_w + ' W' : undefined,
    max_landed_paise: filters.max_landed_paise ? 'Up to ' + money(filters.max_landed_paise) : undefined,
  };
  return Object.entries(labels).flatMap(([field, label]) => label ? [{ field: field as Field, label }] : []);
}

function timeSince(now: Date, updated: Date) {
  const minutes = Math.max(0, Math.floor((now.getTime() - updated.getTime()) / 60000));
  if (!minutes) return 'just now';
  if (minutes < 60) return minutes + (minutes === 1 ? ' minute ago' : ' minutes ago');
  const hours = Math.floor(minutes / 60);
  return hours + (hours === 1 ? ' hour ago' : ' hours ago');
}

function toSearchOffer(row: PublishedOffer, filters: SearchInput, now: Date, price = consumerPrice(row, 1, now)) {
  const freshness = stockFreshness(now, row.stock_as_of);
  const stock_age = timeSince(now, row.stock_as_of);
  return {
    offer_id: row.id, title: row.title, variant: row.label, merchant: row.merchant, category: row.category, power_w: row.power_w,
    catalogue_product_id:row.catalogue_product_id,power_confirmed:row.power_confirmed,...price, arrival_label: dateLabel(price.arrival_date), ...freshness,
    freshness_text: freshness.stock_message ? freshness.stock_message + ' · updated ' + stock_age : 'Stock confirmed ' + stock_age,
    stock_age, attr_match: Number(filters.power_w === undefined || row.power_w === filters.power_w),
    reliability: row.reliability_score, arrives_by_date: !filters.deliver_by || price.arrival_date <= filters.deliver_by,
  };
}

function explain(hit: ReturnType<typeof toSearchOffer>, lowest: number, filters: SearchInput) {
  const forReason = money(hit.landed_paise) + ' delivered · arrives ' + hit.arrival_label +
    (filters.deliver_by ? ', within your deadline.' : '.');
  let against: string;
  if (hit.power_w && !hit.power_confirmed) against = 'Power is not confirmed by seller.';
  else if (hit.landed_paise > lowest) against = money(hit.landed_paise - lowest) + ' more than the lowest matching offer.';
  else if (hit.freshness_value < 1) against = 'Stock was last checked ' + hit.stock_age + '.';
  else if (hit.reliability < 100) against = 'Seller reliability is ' + hit.reliability + '/100.';
  else against = 'Stock was confirmed ' + hit.stock_age + ' and is checked again at checkout.';
  return { for: forReason, against };
}

export async function searchOffers(db: pg.Pool | pg.PoolClient, filters: SearchInput, now: Date, allowed?: string[]) {
  if (filters.category && allowed && !allowed.includes(filters.category)) {
    throw new CommerceError(403, 'CATEGORY_NOT_ALLOWED', 'This agent cannot search that category.');
  }
  if (filters.deliver_by && !filters.deliver_to) {
    throw new CommerceError(422, 'DELIVERY_PIN_REQUIRED', 'Enter a delivery PIN to search by arrival date.');
  }
  const words = filters.q ? buyerWords(filters.q) : [];
  const { rows } = await db.query<PublishedOffer>('SELECT * FROM searchable_catalogue($1,$2)', [allowed ?? null, now]);
  const chips = searchChips(filters);
  const removals = chips.map(chip => ({ ...chip, removed_count: 0, without_filter_count: 0 }));
  const eligible: ReturnType<typeof toSearchOffer>[] = [];
  const leftOut = [];
  let lowestUnlessLimit: number | null = null;
  for (const row of rows) {
    const price = filters.deliver_by || filters.max_landed_paise!==undefined ? consumerPrice(row,1,now) : undefined;
    const searchable = [row.title, row.label, row.power_w ?? ''].join(' ').toLowerCase();
    const failed = new Set<Field>();
    if (words.some(word => !searchable.includes(word))) failed.add('q');
    if (filters.category && row.category !== filters.category) failed.add('category');
    if (filters.deliver_to && !servesPin(row, Number(filters.deliver_to))) failed.add('deliver_to');
    if (filters.deliver_by && price!.arrival_date>filters.deliver_by) failed.add('deliver_by');
    if (filters.power_w!==undefined && (row.power_w!==filters.power_w || (allowed && !row.power_confirmed))) failed.add('power_w');
    if (filters.max_landed_paise!==undefined && price!.landed_paise>filters.max_landed_paise) failed.add('max_landed_paise');

    for (const removal of removals) {
      if (failed.has(removal.field)) {
        removal.removed_count++;
        if (failed.size === 1) removal.without_filter_count++;
      }
    }
    if ([...failed].some(field=>field!=='max_landed_paise' && field!=='deliver_by')) continue;
    const hit = toSearchOffer(row,filters,now,price);
    if (failed.size === 0) eligible.push(hit);
    if (failed.size === 0 || (failed.size === 1 && failed.has('max_landed_paise'))) {
      lowestUnlessLimit = Math.min(lowestUnlessLimit ?? hit.landed_paise, hit.landed_paise);
    }
    if (failed.size) {
      const reasons = [];
      if (failed.has('max_landed_paise')) reasons.push(money(hit.landed_paise - filters.max_landed_paise!) + ' above your limit');
      if (failed.has('deliver_by')) reasons.push('Arrives ' + hit.arrival_label + ', after your deadline');
      leftOut.push({ offer_id: hit.offer_id, title: hit.title, merchant: hit.merchant, arrival_date: hit.arrival_date,
        arrival_label: hit.arrival_label, landed_paise: hit.landed_paise, reason: reasons.join('. ') + '.' });
    }
  }
  const lowest = eligible.reduce((price, offer) => Math.min(price, offer.landed_paise), Infinity);
  const ranked = rankOffers(eligible);
  if (filters.power_w!==undefined) ranked.sort((a,b)=>Number(b.power_confirmed)-Number(a.power_confirmed));
  const offers = ranked.slice(0, 50).map(hit => ({ ...hit, why: explain(hit, lowest, filters) }));
  const restrictive = removals.filter(entry => entry.removed_count)
    .sort((a,b) => b.removed_count - a.removed_count || b.without_filter_count - a.without_filter_count)[0];
  const empty = offers.length ? null : {
    most_restrictive_filter: restrictive?.field ?? null,
    removed_count: restrictive?.removed_count ?? 0,
    without_filter_count: restrictive?.without_filter_count ?? 0,
    lowest_landed_paise: lowestUnlessLimit,
    message: restrictive ? `No offers match all your filters. The ${filterNames[restrictive.field]} filter removes ${restrictive.removed_count}.` +
      (restrictive.without_filter_count ? ` Without it, ${restrictive.without_filter_count} offer${restrictive.without_filter_count === 1 ? ' matches' : 's match'}.` : '') :
      'No available offers match these filters.',
  };
  return { ranking_version: RANKING_VERSION, chips, offers,
    left_out: leftOut.sort((a,b) => a.landed_paise - b.landed_paise || a.offer_id.localeCompare(b.offer_id)).slice(0, 10), empty };
}
