import { createHmac } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { ownedProfile, audit, type Buyer } from './agent-profile.js';
import { CommerceError } from './catalogue.js';
import { refundTooHigh } from './order-refunds.js';

export const refundInput = z.object({
  refund_id: z.uuid(), order_id: z.uuid(), status: z.enum(['pending','completed']),
  amount_paise: z.number().int().positive().max(1100000000), occurred_at: z.iso.datetime(),
}).strict();

type Refund = z.infer<typeof refundInput>;

export function signRefund(secret: string, event: Refund) {
  return createHmac('sha256', secret).update(JSON.stringify([
    'refund', event.refund_id, event.order_id, event.status, event.amount_paise, event.occurred_at,
  ])).digest('hex');
}

export async function recordRefund(client: pg.PoolClient, event: Refund, now: Date, requestId: string) {
  const { rows: [order] } = await client.query<Buyer & { agent_id: string | null; total_paise: number }>(`
    SELECT organization_id,buyer_id,agent_id,total_paise FROM customer_order
    WHERE id=$1 AND organization_id=nullif(current_setting('app.org',true),'')::uuid`, [event.order_id]);
  if (!order) throw new CommerceError(404, 'ORDER_NOT_FOUND', 'Refund order not found.');
  if (order.agent_id) await ownedProfile(client, order, order.agent_id, true);
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,3))', [event.order_id]);
  const { rows: [existing] } = await client.query('SELECT order_id,amount_paise,completed_at,state FROM order_refund WHERE id=$1',
    [event.refund_id]);
  if (existing && (existing.order_id !== event.order_id || existing.amount_paise !== event.amount_paise)) {
    throw new CommerceError(409, 'REFUND_CONFLICT', 'This refund ID was already used.');
  }

  if (!existing) {
    const { rows: [{ total }] } = await client.query('SELECT coalesce(sum(amount_paise),0) AS total FROM order_refund WHERE order_id=$1',
      [event.order_id]);
    if (Number(total) + event.amount_paise > order.total_paise) {
      throw refundTooHigh(order.total_paise - Number(total));
    }
    const inserted = await client.query(`INSERT INTO order_refund(id,organization_id,order_id,amount_paise,requested_at)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
      [event.refund_id, order.organization_id, event.order_id, event.amount_paise, now]);
    if (!inserted.rowCount) throw new CommerceError(409, 'REFUND_CONFLICT', 'This refund ID was already used.');
  }

  if (existing && !['sent_to_partner','completed'].includes(existing.state)) {
    throw new CommerceError(409,'REFUND_NOT_SENT','The refund has not been sent to the partner.');
  }
  if (event.status === 'completed' && !existing?.completed_at) {
    await client.query("UPDATE order_refund SET completed_at=$1,state='completed' WHERE id=$2", [now, event.refund_id]);
    await audit(client, order, 'refund.complete', requestId);
  }
  return { received: true, status: existing?.completed_at ? 'completed' : event.status };
}
