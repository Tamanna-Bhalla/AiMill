import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { arrivalDate, CommerceError, type PublishedOffer } from './catalogue.js';

export interface Buyer {
  organization_id: string;
  buyer_id: string;
}

export interface Agent extends Buyer {
  id: string;
  scopes: string[];
  categories: string[];
  order_limit_paise: number;
  month_limit_paise: number;
}

interface Quote {
  id: string;
  organization_id: string;
  buyer_id: string;
  agent_id: string | null;
  offer_id: string;
  quantity: number;
  pin: number;
  title: string;
  merchant: string;
  return_policy: string;
  arrival_date: string;
  unit_price_paise: number;
  delivery_paise: number;
  total_paise: number;
  expires_at: Date;
  requested_at: Date | null;
  approved_at: Date | null;
  superseded_at: Date | null;
  payment_id: string | null;
}

export const quoteInput = z.object({
  offer_id: z.uuid(),
  quantity: z.number().int().min(1).max(100).default(1),
  deliver_to: z.string().regex(/^[1-9]\d{5}$/),
}).strict();

export const requestApprovalInput = z.object({ quote_id: z.uuid() }).strict();
export const humanApprovalInput = z.object({
  approved_total_paise: z.number().int().positive(),
}).strict();

export const agentInput = z.object({
  request_id: z.string().min(1).max(128),
  purpose: z.string().min(1).max(200),
  arguments: z.unknown(),
}).strict();

export async function agentIdentity(pool: pg.Pool, bearer: string | undefined, now: Date) {
  const token = bearer?.match(/^Bearer ([a-zA-Z0-9._~-]{32,256})$/i)?.[1];
  const hash = token && createHash('sha256').update(token).digest('hex');
  if (hash) {
    const { rows: [identity] } = await pool.query<Buyer & { id: string }>('SELECT * FROM agent_identity($1,$2)', [hash, now]);
    if (identity) return identity;
  }
  throw new CommerceError(401, 'PROFILE_INACTIVE', 'Agent credentials are invalid or inactive.');
}

export async function activeAgent(client: pg.PoolClient, buyer: Buyer, profileId: string, now: Date) {
  const { rows: [agent] } = await client.query<Agent>(`SELECT id,organization_id,buyer_id,scopes,categories,
      order_limit_paise,month_limit_paise FROM agent_profile
    WHERE id=$1 AND buyer_id=$2 AND revoked_at IS NULL AND expires_at>$3 FOR UPDATE`, [profileId, buyer.buyer_id, now]);
  if (!agent) throw new CommerceError(401, 'PROFILE_INACTIVE', 'Agent profile is inactive.');
  return agent;
}

async function audit(client: pg.PoolClient, buyer: Buyer, action: string, requestId: string) {
  await client.query('INSERT INTO audit_event(organization_id,actor_id,action,request_id) VALUES ($1,$2,$3,$4)',
    [buyer.organization_id, buyer.buyer_id, action, requestId]);
}

async function requireOffer(client: pg.PoolClient, offerId: string, pin: number, now: Date) {
  const { rows: [offer] } = await client.query<PublishedOffer>('SELECT * FROM lock_catalogue_offer($1)', [offerId]);
  if (!offer || now.getTime() - offer.updated_at.getTime() > 72 * 3600000) {
    throw new CommerceError(409, 'OUT_OF_STOCK', 'Fresh stock could not be confirmed.');
  }
  if (pin < offer.pin_min || pin > offer.pin_max) throw new CommerceError(422, 'AREA_NOT_SERVED', 'The merchant cannot deliver to that PIN.');
  return offer;
}

async function agentBudget(client: pg.PoolClient, agent: Agent, total: number, now: Date, excludeQuote?: string) {
  if (total > agent.order_limit_paise) throw new CommerceError(403, 'ORDER_LIMIT', 'This quote exceeds the agent order limit.');
  const { rows: [{ open, used }] } = await client.query<{ open: number; used: string }>(`
    SELECT count(*) FILTER (WHERE o.id IS NULL)::int AS open, coalesce(sum(q.total_paise),0) AS used
    FROM quote q LEFT JOIN customer_order o ON o.quote_id=q.id
    WHERE q.agent_id=$1 AND q.id IS DISTINCT FROM $3::uuid AND (
      (o.id IS NULL AND q.expires_at>$2 AND q.superseded_at IS NULL)
      OR o.created_at >= date_trunc('month',$2::timestamptz AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata'
    )`, [agent.id, now, excludeQuote ?? null]);
  if (!excludeQuote && open >= 5) throw new CommerceError(429, 'TOO_MANY_OPEN_QUOTES', 'This agent already has five open quotes.');
  if (Number(used) + total > agent.month_limit_paise) {
    throw new CommerceError(403, 'MONTH_LIMIT', 'This quote exceeds the agent monthly limit.');
  }
}

export async function createQuote(client: pg.PoolClient, buyer: Buyer, input: z.infer<typeof quoteInput>,
  key: string, now: Date, requestId: string, agent?: Agent, requestImmediately = !agent) {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1))', [buyer.buyer_id + ':' + key]);
  const { rows: [existing] } = await client.query<Quote>(`SELECT *, arrival_date::text FROM quote
    WHERE buyer_id=$1 AND creation_key=$2`, [buyer.buyer_id, key]);
  const pin = Number(input.deliver_to);
  if (existing) {
    if (existing.offer_id !== input.offer_id || existing.quantity !== input.quantity ||
        existing.pin !== pin || existing.agent_id !== (agent?.id ?? null)) {
      throw new CommerceError(409, 'IDEMPOTENCY_CONFLICT', 'This quote key was used with different inputs.');
    }
    return { quote: existing, created: false };
  }
  const offer = await requireOffer(client, input.offer_id, pin, now);
  if (agent && !agent.categories.includes(offer.category)) {
    throw new CommerceError(403, 'CATEGORY_NOT_ALLOWED', 'This agent cannot quote that category.');
  }
  const total = offer.price_paise * input.quantity + offer.delivery_paise;
  if (agent) await agentBudget(client, agent, total, now);
  const { rows: [{ held }] } = await client.query('SELECT held_quantity($1,$2) AS held', [offer.id, now]);
  if (offer.stock < input.quantity) throw new CommerceError(409, 'OUT_OF_STOCK', 'There is insufficient stock.');
  if (offer.stock - Number(held) < input.quantity) throw new CommerceError(409, 'RESERVED', 'This stock is reserved.');

  const { rows: [quote] } = await client.query<Quote>(`INSERT INTO quote (organization_id,buyer_id,agent_id,
    offer_id,creation_key,quantity,pin,title,merchant,return_policy,arrival_date,unit_price_paise,delivery_paise,
    created_at,expires_at,requested_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *, arrival_date::text`, [
    buyer.organization_id, buyer.buyer_id, agent?.id ?? null, offer.id, key, input.quantity, pin,
    offer.title, offer.merchant, offer.return_policy, arrivalDate(now, offer.delivery_days), offer.price_paise, offer.delivery_paise,
    now, new Date(now.getTime() + 900000), requestImmediately ? now : null,
  ]);
  await audit(client, buyer, 'quote.create', requestId);
  return { quote, created: true };
}

export function quoteSummary(q: Quote) {
  return {
    quote_id: q.id, quantity: q.quantity, unit_price_paise: q.unit_price_paise, delivery_paise: q.delivery_paise,
    total_paise: q.total_paise, arrival_date: q.arrival_date, expires_at: q.expires_at,
  };
}

async function ownedQuote(client: pg.PoolClient, buyer: Buyer, id: string, lock = false) {
  const { rows: [quote] } = await client.query<Quote>(`SELECT *,arrival_date::text FROM quote
    WHERE id=$1 AND buyer_id=$2 ${lock ? 'FOR UPDATE' : ''}`, [id, buyer.buyer_id]);
  if (!quote) throw new CommerceError(404, 'NOT_FOUND', 'Quote not found.');
  return quote;
}

function checkExpiry(q: Quote, now: Date) {
  if (q.expires_at <= now || q.superseded_at) {
    throw new CommerceError(409, 'QUOTE_EXPIRED', 'This quote expired. Refresh it before approving.');
  }
}

async function checkOfferTerms(client: pg.PoolClient, q: Quote, now: Date) {
  const offer = await requireOffer(client, q.offer_id, q.pin, now);
  if (offer.price_paise !== q.unit_price_paise || offer.delivery_paise !== q.delivery_paise ||
      offer.return_policy !== q.return_policy || arrivalDate(now, offer.delivery_days) !== q.arrival_date) {
    throw new CommerceError(409, 'PRICE_CHANGED', 'The merchant changed the terms. Refresh the quote before approving.');
  }
  if (offer.stock < q.quantity) throw new CommerceError(409, 'OUT_OF_STOCK', 'There is insufficient stock.');
  return offer;
}

export async function requestApproval(client: pg.PoolClient, agent: Agent, id: string, now: Date, requestId: string) {
  const q = await ownedQuote(client, agent, id, true);
  if (q.agent_id !== agent.id) throw new CommerceError(404, 'NOT_FOUND', 'Quote not found.');
  checkExpiry(q, now);
  if (!q.requested_at) {
    const { rows: [{ count }] } = await client.query(`SELECT count(*)::int AS count FROM quote
      WHERE agent_id=$1 AND requested_at>$2::timestamptz-interval '1 hour'`, [agent.id, now]);
    if (count >= 3) throw new CommerceError(429, 'APPROVAL_RATE_LIMIT', 'Try requesting approval later.');
    await client.query('UPDATE quote SET requested_at=$1 WHERE id=$2', [now, q.id]);
    await audit(client, agent, 'quote.request_approval', requestId);
  }
  return { status: 'approval_required', approval_url: `/approve/${q.id}`, expires_at: q.expires_at };
}

export async function buyerQuote(client: pg.PoolClient, buyer: Buyer, id: string) {
  const q = await ownedQuote(client, buyer, id);
  if (!q.requested_at) throw new CommerceError(404, 'NOT_FOUND', 'Quote not found.');
  const { rows: [order] } = await client.query('SELECT id,status FROM customer_order WHERE quote_id=$1', [q.id]);
  return { ...quoteSummary(q), title: q.title, merchant: q.merchant, return_policy: q.return_policy,
    deliver_to: String(q.pin), payment_id: q.payment_id, order: order ?? null };
}

export async function approveQuote(client: pg.PoolClient, buyer: Buyer, id: string, amount: number, now: Date, requestId: string) {
  const original = await ownedQuote(client, buyer, id);
  if (!original.requested_at) throw new CommerceError(404, 'NOT_FOUND', 'Quote not found.');
  if (original.total_paise !== amount) throw new CommerceError(409, 'PRICE_CHANGED', 'Approve the quoted total shown on the page.');
  if (original.payment_id) return { payment_id: original.payment_id, total_paise: original.total_paise };
  const agent = original.agent_id ? await activeAgent(client, buyer, original.agent_id, now) : undefined;
  const q = await ownedQuote(client, buyer, id, true);
  if (q.payment_id) return { payment_id: q.payment_id, total_paise: q.total_paise };
  checkExpiry(q, now);
  const offer = await checkOfferTerms(client, q, now);
  if (agent) {
    if (!agent.categories.includes(offer.category)) throw new CommerceError(403, 'CATEGORY_NOT_ALLOWED', 'This agent cannot quote that category.');
    await agentBudget(client, agent, amount, now, q.id);
  }
  const paymentId = randomUUID();
  await client.query('UPDATE quote SET approved_at=$1,payment_id=$2 WHERE id=$3', [now, paymentId, q.id]);
  await audit(client, buyer, 'quote.approve', requestId);
  return { payment_id: paymentId, total_paise: q.total_paise };
}

export async function refreshQuote(client: pg.PoolClient, buyer: Buyer, id: string, key: string, now: Date, requestId: string) {
  const original = await ownedQuote(client, buyer, id);
  if (!original.requested_at) throw new CommerceError(404, 'NOT_FOUND', 'Quote not found.');
  const agent = original.agent_id ? await activeAgent(client, buyer, original.agent_id, now) : undefined;
  const q = await ownedQuote(client, buyer, id, true);
  const { rowCount } = await client.query('SELECT 1 FROM customer_order WHERE quote_id=$1', [q.id]);
  if (rowCount) throw new CommerceError(409, 'ORDER_EXISTS', 'This quote already has an order.');
  if (q.superseded_at) {
    const { rows: [replacement] } = await client.query<Quote>(`SELECT *, arrival_date::text FROM quote
      WHERE buyer_id=$1 AND starts_with(creation_key,$2)`, [buyer.buyer_id, `refresh:${q.id}:`]);
    if (replacement) return { quote: replacement, created: false };
    throw new CommerceError(409, 'QUOTE_EXPIRED', 'This quote has already been replaced.');
  }
  await client.query('UPDATE quote SET superseded_at=$1 WHERE id=$2', [now, q.id]);
  return createQuote(client, buyer, { offer_id: q.offer_id, quantity: q.quantity, deliver_to: String(q.pin) },
    `refresh:${q.id}:${key}`, now, requestId, agent, true);
}

export const paymentInput = z.object({
  event_id: z.uuid(), payment_id: z.uuid(), status: z.literal('paid'),
  amount_paise: z.number().int().positive().max(1100000000), occurred_at: z.iso.datetime(),
}).strict();
type Payment = z.infer<typeof paymentInput>;

export function signPayment(secret: string, event: Payment) {
  return createHmac('sha256', secret).update(JSON.stringify([
    event.event_id, event.payment_id, event.status, event.amount_paise, event.occurred_at,
  ])).digest('hex');
}

export function verifyPayment(secret: string, event: Payment, signature: string | undefined, now: Date) {
  const age = now.getTime() - Date.parse(event.occurred_at);
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature) || age > 300000 || age < -30000 ||
    !timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(signPayment(secret, event), 'hex'))) {
    throw new CommerceError(401, 'BAD_SIGNATURE', 'Invalid or expired payment event.');
  }
}

export async function recordPayment(client: pg.PoolClient, quoteId: string, event: Payment, now: Date, requestId: string) {
  const { rows: [quote] } = await client.query<Quote>('SELECT *,arrival_date::text FROM quote WHERE id=$1 AND payment_id=$2 FOR UPDATE',
    [quoteId, event.payment_id]);
  if (!quote?.approved_at) throw new CommerceError(404, 'PAYMENT_NOT_FOUND', 'Approved payment not found.');
  if (quote.total_paise !== event.amount_paise) throw new CommerceError(422, 'AMOUNT_MISMATCH', 'The payment amount differs from the approval.');
  const inserted = await client.query(`INSERT INTO payment_event(id,organization_id,quote_id,amount_paise,received_at)
    VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`, [event.event_id, quote.organization_id, quote.id, event.amount_paise, now]);
  if (!inserted.rowCount) {
    const duplicate = await client.query('SELECT 1 FROM payment_event WHERE id=$1 AND quote_id=$2', [event.event_id, quote.id]);
    if (!duplicate.rowCount) throw new CommerceError(409, 'EVENT_CONFLICT', 'This payment event ID is already in use.');
  }
  const { rowCount: alreadyOrdered } = await client.query('SELECT 1 FROM customer_order WHERE quote_id=$1', [quote.id]);
  if (!alreadyOrdered) {
    checkExpiry(quote, now);
    await checkOfferTerms(client, quote, now);
  }
  try {
    const { rows: [{ order_id }] } = await client.query('SELECT complete_order($1,$2,$3) AS order_id', [quote.id, event.event_id, now]);
    if (!alreadyOrdered) await audit(client, quote, 'order.create', requestId);
    return { received: true, order_id };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'P0001') {
      throw new CommerceError(409, error.message, 'The approved offer is no longer available at those terms.');
    }
    throw error;
  }
}

export async function simulatePayment(client: pg.PoolClient, buyer: Buyer, paymentId: string, now: Date, requestId: string) {
  const { rows: [q] } = await client.query<Quote>('SELECT * FROM quote WHERE buyer_id=$1 AND payment_id=$2', [buyer.buyer_id, paymentId]);
  if (!q) throw new CommerceError(404, 'PAYMENT_NOT_FOUND', 'Approved payment not found.');
  return recordPayment(client, q.id, { event_id: paymentId, payment_id: paymentId, status: 'paid',
    amount_paise: q.total_paise, occurred_at: now.toISOString() }, now, requestId);
}
