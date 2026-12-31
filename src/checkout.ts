import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { CommerceError, type PublishedOffer } from './catalogue.js';
import { consumerPrice, servesPin } from './pricing.js';

import { activeAgent, audit, ensureAgentActive, ownedProfile, type Agent, type Buyer } from './agent-profile.js';
import { checkAgentOffer, mayRequest, openSpend } from './agent-spend.js';
import { requireAddress } from './buyer-address.js';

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
  return_cost_paise: number;
  arrival_date: string;
  unit_price_paise: number;
  delivery_paise: number;
  free_delivery_from_paise: number | null;
  delivery_rule_paise: number;
  total_paise: number;
  expires_at: Date;
  expired_at: Date | null;
  requested_at: Date | null;
  approved_at: Date | null;
  superseded_at: Date | null;
  cancelled_at: Date | null;
  cancel_reason: 'agent_revoked' | 'limit_lowered' | null;
  declined_at: Date | null;
  replaces_quote_id: string | null;
  address_id: string | null;
  payment_id: string | null;
  payment_state: 'ready' | 'pending' | 'failed' | 'paid' | null;
}

export const quoteInput = z.object({
  offer_id: z.uuid(),
  quantity: z.number().int().min(1).max(100).default(1),
  deliver_to: z.string().regex(/^[1-9]\d{5}$/),
}).strict();

export const humanApprovalInput = z.object({
  approved_total_paise: z.number().int().positive(),
  address_id: z.uuid(),
}).strict();

async function requireOffer(client: pg.PoolClient, offerId: string, pin: number, now: Date) {
  const { rows: [offer] } = await client.query<PublishedOffer>('SELECT * FROM lock_catalogue_offer($1)', [offerId]);
  if (!offer || now.getTime() - offer.stock_as_of.getTime() > 72 * 3600000) {
    throw new CommerceError(409, 'OUT_OF_STOCK', 'Fresh stock could not be confirmed.');
  }
  if (!servesPin(offer, pin)) throw new CommerceError(422, 'AREA_NOT_SERVED', 'The merchant cannot deliver to that PIN.');
  return offer;
}

async function checkOpenQuotes(client: pg.PoolClient, agent: Agent, now: Date) {
  const { rows: [{ count }] } = await client.query(`SELECT count(*)::int AS count FROM quote q
    WHERE q.agent_id=$1 AND q.expires_at>$2 AND q.expired_at IS NULL AND q.superseded_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM customer_order o WHERE o.quote_id=q.id)`, [agent.id, now]);
  if (count >= 5) throw new CommerceError(429, 'TOO_MANY_OPEN_QUOTES', 'This agent already has five open quotes.');
}

export async function createQuote(client: pg.PoolClient, buyer: Buyer, input: z.infer<typeof quoteInput>,
  key: string, now: Date, requestId: string, agent?: Agent, requestImmediately = !agent, replaces?: string) {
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
  const price = consumerPrice(offer, input.quantity, now);
  if (agent) {
    checkAgentOffer(agent, offer.category, price.landed_paise);
    await checkOpenQuotes(client, agent, now);
  }
  const { rows: [{ held }] } = await client.query('SELECT held_quantity($1,$2) AS held', [offer.id, now]);
  if (offer.stock < input.quantity) throw new CommerceError(409, 'OUT_OF_STOCK', 'There is insufficient stock.');
  if (offer.stock - Number(held) < input.quantity) throw new CommerceError(409, 'RESERVED', 'This stock is reserved.');

  const { rows: [quote] } = await client.query<Quote>(`INSERT INTO quote (organization_id,buyer_id,agent_id,
    offer_id,creation_key,quantity,pin,title,merchant,return_policy,arrival_date,unit_price_paise,delivery_paise,
    created_at,expires_at,requested_at,replaces_quote_id,delivery_rule_paise,free_delivery_from_paise,return_cost_paise)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING *, arrival_date::text`, [
    buyer.organization_id, buyer.buyer_id, agent?.id ?? null, offer.id, key, input.quantity, pin,
    offer.title, offer.merchant, offer.return_policy, price.arrival_date, price.unit_price_paise, price.delivery_paise,
    now, new Date(now.getTime() + 900000), requestImmediately ? now : null, replaces ?? null,
    offer.delivery_paise, offer.free_delivery_from_paise, offer.return_cost_paise,
  ]);
  if (agent && requestImmediately) await openSpend(client, agent, { ...quote, category: offer.category }, now);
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
  checkCancelled(q);
  if (q.declined_at) throw new CommerceError(409, 'QUOTE_DECLINED', 'This request was already answered.');
  if (q.expires_at <= now || q.expired_at || q.superseded_at) {
    throw new CommerceError(409, 'QUOTE_EXPIRED', 'This quote expired. Refresh it before approving.', {
      review_path:'/approve/'+q.id, refresh_path:'/api/v1/quotes/'+q.id+'/refresh',
    });
  }
}

function checkCancelled(q: Quote) {
  if (q.cancelled_at) throw new CommerceError(409, 'QUOTE_CANCELLED', q.cancel_reason === 'limit_lowered' ?
    'This quote was cancelled when the agent limits were lowered.' : 'This quote was cancelled when the agent was revoked.');
}

function isCheckingPayment(q: Quote) {
  return q.payment_state === 'pending' || q.payment_state === 'failed';
}

async function checkOfferTerms(client: pg.PoolClient, q: Quote, now: Date) {
  const offer = await requireOffer(client, q.offer_id, q.pin, now);
  const price = consumerPrice(offer, q.quantity, now);
  if (price.unit_price_paise !== q.unit_price_paise || price.delivery_paise !== q.delivery_paise ||
      offer.delivery_paise !== q.delivery_rule_paise || offer.free_delivery_from_paise !== q.free_delivery_from_paise ||
      offer.return_policy !== q.return_policy || offer.return_cost_paise !== q.return_cost_paise || price.arrival_date !== q.arrival_date) {
    throw new CommerceError(409, 'PRICE_CHANGED', 'The merchant changed the terms. Refresh the quote before approving.');
  }
  if (offer.stock < q.quantity) throw new CommerceError(409, 'OUT_OF_STOCK', 'There is insufficient stock.');
  return offer;
}

export async function requestApproval(client: pg.PoolClient, agent: Agent, id: string, now: Date, requestId: string) {
  const q = await ownedQuote(client, agent, id, true);
  if (q.agent_id !== agent.id) throw new CommerceError(404, 'NOT_FOUND', 'Quote not found.');
  checkExpiry(q, now);
  const offer = await checkOfferTerms(client, q, now);
  await openSpend(client, agent, { ...q, category: offer.category }, now);
  if (!q.requested_at) {
    const { rows: [{ count }] } = await client.query(`SELECT count(*)::int AS count FROM quote
      WHERE agent_id=$1 AND requested_at>$2::timestamptz-interval '1 hour' AND starts_with(creation_key,'agent:')`, [agent.id, now]);
    if (count >= 3) throw new CommerceError(429, 'APPROVAL_RATE_LIMIT', 'Try requesting approval later.');
    await client.query('UPDATE quote SET requested_at=$1 WHERE id=$2', [now, q.id]);
    await audit(client, agent, 'quote.request_approval', requestId);
  }
  return { status: 'approval_required', approval_url: `/approve/${q.id}`, expires_at: q.expires_at };
}

export async function approvalStatus(client: pg.PoolClient, agent: Agent, id: string, now: Date) {
  const q = await ownedQuote(client, agent, id);
  if (q.agent_id !== agent.id) throw new CommerceError(404, 'NOT_FOUND', 'Quote not found.');
  if (q.declined_at) return { status: 'declined' };
  if (q.cancelled_at) return { status: 'cancelled' };
  if (q.payment_state === 'paid') return { status: 'paid' };
  if (q.superseded_at) return { status: 'replaced' };
  if (q.expired_at || q.expires_at <= now) return { status: 'expired' };
  if (q.approved_at) return { status: 'approved' };
  return { status: q.requested_at ? 'approval_required' : 'draft' };
}

export async function buyerQuote(client: pg.PoolClient, buyer: Buyer, id: string, now: Date) {
  const q = await ownedQuote(client, buyer, id);
  if (!q.requested_at) throw new CommerceError(404, 'NOT_FOUND', 'Quote not found.');
  const { rows: [order] } = await client.query('SELECT id,status FROM customer_order WHERE quote_id=$1', [q.id]);
  const agent = q.agent_id ? await ownedProfile(client, buyer, q.agent_id) : undefined;
  const previous = q.replaces_quote_id ? await ownedQuote(client, buyer, q.replaces_quote_id) : undefined;
  return { ...quoteSummary(q), title: q.title, merchant: q.merchant, return_policy: q.return_policy, return_cost_paise: q.return_cost_paise,
    deliver_to: String(q.pin), server_time: now, item_subtotal_paise: q.total_paise - q.delivery_paise,
    payment_id: q.payment_id, payment_state: q.payment_state,
    cancelled_at: q.cancelled_at, cancel_reason: q.cancel_reason, declined_at: q.declined_at, address_id: q.address_id, prepared_by: agent?.name ?? null,
    agent_id: q.agent_id, previous_total_paise: previous?.total_paise ?? null, order: order ?? null };
}

export async function approveQuote(client: pg.PoolClient, buyer: Buyer, id: string,
  input: z.infer<typeof humanApprovalInput>, now: Date, requestId: string) {
  const original = await ownedQuote(client, buyer, id);
  if (!original.requested_at) throw new CommerceError(404, 'NOT_FOUND', 'Quote not found.');
  if (original.total_paise !== input.approved_total_paise) throw new CommerceError(409, 'PRICE_CHANGED', 'Approve the quoted total shown on the page.');
  const agent = original.agent_id ? await ownedProfile(client, buyer, original.agent_id, true) : undefined;
  const q = await ownedQuote(client, buyer, id, true);
  await requireAddress(client, buyer, input.address_id, q.pin);
  if (q.payment_state === 'paid') return { payment_id: q.payment_id, total_paise: q.total_paise };
  checkExpiry(q, now);
  const offer = await checkOfferTerms(client, q, now);
  if (q.payment_id) {
    if (q.address_id && q.address_id !== input.address_id) {
      throw new CommerceError(409, 'ADDRESS_CHANGED', 'The approval already has a delivery address.');
    }
    return { payment_id: q.payment_id, total_paise: q.total_paise };
  }
  if (agent) {
    ensureAgentActive(agent, now);
    await mayRequest(client, agent, { ...q, category: offer.category }, now);
  }
  const paymentId = randomUUID();
  await client.query("UPDATE quote SET approved_at=$1,payment_id=$2,address_id=$3,payment_state='ready' WHERE id=$4",
    [now, paymentId, input.address_id, q.id]);
  await audit(client, buyer, 'quote.approve', requestId);
  return { payment_id: paymentId, total_paise: q.total_paise };
}

export async function refreshQuote(client: pg.PoolClient, buyer: Buyer, id: string, key: string, now: Date, requestId: string) {
  const original = await ownedQuote(client, buyer, id);
  if (!original.requested_at) throw new CommerceError(404, 'NOT_FOUND', 'Quote not found.');
  checkCancelled(original);
  const agent = original.agent_id ? await activeAgent(client, buyer, original.agent_id, now) : undefined;
  const q = await ownedQuote(client, buyer, id, true);
  checkCancelled(q);
  if (q.declined_at) throw new CommerceError(409, 'QUOTE_DECLINED', 'This request was already answered.');
  if (isCheckingPayment(q)) throw new CommerceError(409, 'PAYMENT_CHECKING', 'We are checking your payment');
  const { rowCount } = await client.query('SELECT 1 FROM customer_order WHERE quote_id=$1', [q.id]);
  if (rowCount) throw new CommerceError(409, 'ORDER_EXISTS', 'This quote already has an order.');
  if (q.superseded_at) {
    const { rows: [replacement] } = await client.query<Quote>(`SELECT *, arrival_date::text FROM quote
      WHERE buyer_id=$1 AND replaces_quote_id=$2`, [buyer.buyer_id, q.id]);
    if (replacement) return { quote: replacement, created: false };
    throw new CommerceError(409, 'QUOTE_EXPIRED', 'This quote has already been replaced.');
  }
  await client.query('UPDATE quote SET superseded_at=$1 WHERE id=$2', [now, q.id]);
  await client.query("UPDATE agent_spend SET state='released',closed_at=$1 WHERE quote_id=$2 AND state='open'", [now, q.id]);
  return createQuote(client, buyer, { offer_id: q.offer_id, quantity: q.quantity, deliver_to: String(q.pin) },
    `refresh:${q.id}:${key}`, now, requestId, agent, true, q.id);
}

export async function reviewQuote(client: pg.PoolClient, buyer: Buyer, id: string, now: Date, requestId: string) {
  const first = await ownedQuote(client, buyer, id);
  if (first.agent_id) await ownedProfile(client, buyer, first.agent_id, true);
  const { rows: [latest] } = await client.query<{ id: string }>(`WITH RECURSIVE revisions AS (
    SELECT id,0 AS depth FROM quote WHERE id=$1 AND buyer_id=$2
    UNION ALL
    SELECT q.id,r.depth+1 FROM quote q JOIN revisions r ON q.replaces_quote_id=r.id WHERE q.buyer_id=$2
  ) SELECT id FROM revisions ORDER BY depth DESC LIMIT 1`, [id, buyer.buyer_id]);
  const q = await ownedQuote(client, buyer, latest.id, true);
  if (!q.requested_at) throw new CommerceError(404, 'NOT_FOUND', 'Quote not found.');
  if (q.cancelled_at || q.declined_at || q.payment_state === 'paid' || isCheckingPayment(q)) {
    return buyerQuote(client, buyer, q.id, now);
  }
  try {
    checkExpiry(q, now);
    await checkOfferTerms(client, q, now);
    return buyerQuote(client, buyer, q.id, now);
  } catch (error) {
    if (!(error instanceof CommerceError) || !['QUOTE_EXPIRED', 'PRICE_CHANGED'].includes(error.code)) throw error;
    const replacement = await refreshQuote(client, buyer, q.id, 'review', now, requestId);
    return buyerQuote(client, buyer, replacement.quote.id, now);
  }
}

export async function declineQuote(client: pg.PoolClient, buyer: Buyer, id: string, now: Date, requestId: string) {
  const before = await ownedQuote(client, buyer, id);
  if (before.agent_id) await ownedProfile(client, buyer, before.agent_id, true);
  const q = await ownedQuote(client, buyer, id, true);
  if (!q.requested_at) throw new CommerceError(404, 'NOT_FOUND', 'Quote not found.');
  if (q.declined_at) return { status: 'declined' };
  checkExpiry(q, now);
  if (q.approved_at) throw new CommerceError(409, 'APPROVAL_EXISTS', 'This request was already answered.');
  await client.query('UPDATE quote SET declined_at=$1,superseded_at=$1 WHERE id=$2', [now, q.id]);
  await client.query("UPDATE agent_spend SET state='released',closed_at=$1 WHERE quote_id=$2 AND state='open'", [now, q.id]);
  await audit(client, buyer, 'quote.decline', requestId);
  return { status: 'declined' };
}

export const paymentInput = z.object({
  event_id: z.uuid(), payment_id: z.uuid(), status: z.enum(['pending','failed','paid']),
  amount_paise: z.number().int().positive().max(1100000000), occurred_at: z.iso.datetime(),
}).strict();
type Payment = z.infer<typeof paymentInput>;

export function signPayment(secret: string, event: Payment) {
  return createHmac('sha256', secret).update(JSON.stringify([
    event.event_id, event.payment_id, event.status, event.amount_paise, event.occurred_at,
  ])).digest('hex');
}

export function verifyPayment(secret: string, event: Payment, signature: string | undefined, now: Date) {
  verifyEventSignature(signPayment(secret, event), signature, event.occurred_at, now);
}

export function verifyEventSignature(expected: string, signature: string | undefined, occurredAt: string, now: Date) {
  const age = now.getTime() - Date.parse(occurredAt);
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature) || age > 300000 || age < -30000 ||
    !timingSafeEqual(Buffer.from(signature, 'hex'), Buffer.from(expected, 'hex'))) {
    throw new CommerceError(401, 'BAD_SIGNATURE', 'Invalid or expired payment event.');
  }
}

export async function recordPayment(client: pg.PoolClient, quoteId: string, event: Payment, now: Date, requestId: string) {
  const { rows: [owner] } = await client.query<Quote>('SELECT * FROM quote WHERE id=$1 AND payment_id=$2',
    [quoteId, event.payment_id]);
  if (owner?.agent_id) await ownedProfile(client, owner, owner.agent_id, true);
  const { rows: [quote] } = await client.query<Quote>('SELECT *,arrival_date::text FROM quote WHERE id=$1 AND payment_id=$2 FOR UPDATE',
    [quoteId, event.payment_id]);
  if (!quote?.approved_at) throw new CommerceError(404, 'PAYMENT_NOT_FOUND', 'Approved payment not found.');
  if (quote.total_paise !== event.amount_paise) throw new CommerceError(422, 'AMOUNT_MISMATCH', 'The payment amount differs from the approval.');
  const inserted = await client.query(`INSERT INTO payment_event(id,organization_id,quote_id,amount_paise,received_at,status)
    VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`, [event.event_id, quote.organization_id, quote.id, event.amount_paise, now,event.status]);
  if (!inserted.rowCount) {
    const duplicate = await client.query('SELECT 1 FROM payment_event WHERE id=$1 AND quote_id=$2 AND status=$3', [event.event_id, quote.id,event.status]);
    if (!duplicate.rowCount) throw new CommerceError(409, 'EVENT_CONFLICT', 'This payment event ID is already in use.');
  }
  const { rows: [existing] } = await client.query('SELECT id FROM customer_order WHERE quote_id=$1', [quote.id]);
  if (existing) return { received: true, status: 'paid', order_id: existing.id as string };
  if (event.status !== 'paid') {
    if (inserted.rowCount) await client.query('UPDATE quote SET payment_state=$1 WHERE id=$2', [event.status, quote.id]);
    return { received: true, status: inserted.rowCount ? event.status : quote.payment_state, order_id: null };
  }
  checkExpiry(quote, now);
  await checkOfferTerms(client, quote, now);
  try {
    const { rows: [{ order_id }] } = await client.query('SELECT complete_order($1,$2,$3) AS order_id', [quote.id, event.event_id, now]);
    if (quote.agent_id) {
      const settled = await client.query("UPDATE agent_spend SET state='spent',closed_at=$1 WHERE quote_id=$2 AND state='open'", [now, quote.id]);
      if (!settled.rowCount) throw new CommerceError(409, 'PAYMENT_NOT_APPROVED', 'The agent request has no active spend hold.');
    }
    await client.query("UPDATE quote SET payment_state='paid' WHERE id=$1", [quote.id]);
    await audit(client, quote, 'order.create', requestId);
    return { received: true, status: 'paid', order_id };
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'P0001') {
      throw new CommerceError(409, error.message, 'The approved offer is no longer available at those terms.');
    }
    throw error;
  }
}

export async function simulatePayment(client: pg.PoolClient, buyer: Buyer, paymentId: string, now: Date, requestId: string, status: Payment['status']) {
  const { rows: [q] } = await client.query<Quote>('SELECT * FROM quote WHERE buyer_id=$1 AND payment_id=$2', [buyer.buyer_id, paymentId]);
  if (!q) throw new CommerceError(404, 'PAYMENT_NOT_FOUND', 'Approved payment not found.');
  return recordPayment(client, q.id, { event_id: status === 'paid' ? paymentId : randomUUID(), payment_id: paymentId, status,
    amount_paise: q.total_paise, occurred_at: now.toISOString() }, now, requestId);
}

export async function recordPartnerPayment(client: pg.PoolClient, quoteId: string, event: Payment, now: Date, requestId: string) {
  try {
    return {payment:await recordPayment(client,quoteId,event,now,requestId)};
  } catch (error) {
    if (!(error instanceof CommerceError) || error.code!=='AMOUNT_MISMATCH') throw error;
    const saved=await client.query(`INSERT INTO payment_exception(event_id,organization_id,quote_id,expected_paise,received_paise,detected_at)
      SELECT $1,organization_id,id,total_paise,$3,$4 FROM quote WHERE id=$2 ON CONFLICT DO NOTHING`,
    [event.event_id,quoteId,event.amount_paise,now]);
    if (saved.rowCount) await client.query(`INSERT INTO audit_event(organization_id,actor_id,action,request_id,occurred_at)
      SELECT organization_id,'00000000-0000-0000-0000-000000000000','payment.amount_mismatch',$2,$3 FROM quote WHERE id=$1`,
    [quoteId,requestId,now]);
    return {error};
  }
}
