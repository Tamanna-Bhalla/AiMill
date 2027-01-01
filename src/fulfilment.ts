import type { Routes } from './route-access.js';

import type { RequestHandler } from 'express';
import type { Pool } from 'pg';
import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import type { Clock } from './clock.js';
import type { Tenant } from './database.js';

export const orderBuyer = ['consumer'];
export const orderMerchant = ['merchant_owner','catalogue_manager'];
export type OrderActor = { organization_id: string; user_id: string };
export type OrderAccess = (...roles: string[]) => RequestHandler;

export function fulfilmentInput<T>(schema: z.ZodType<T>, data: unknown) {
  const result = schema.safeParse(data);
  if (!result.success) throw new CommerceError(400,'BAD_REQUEST',result.error.issues[0].message);
  return result.data;
}

export function fulfilmentResult(code: string) {
  if (code==='OK') return;
  if (code==='NOT_FOUND') throw new CommerceError(404,'NOT_FOUND','Order not found.');
  if (code==='ACCEPTANCE_EXPIRED') throw new CommerceError(409,code,'The four working hours to accept have elapsed.');
  throw new CommerceError(409,code,'This order is no longer in the required state.');
}

export function registerFulfilment(app: Routes, tenant: Tenant, allow: OrderAccess) {
  app.get('/api/v1/merchant/reliability',allow(...orderMerchant),async (_req,res) => {
    const user: OrderActor = res.locals.user;
    const history = await tenant(user.organization_id,async c => (await c.query(`
      SELECT score_date::text,orders,cancelled,late,score FROM merchant_score ORDER BY score_date DESC LIMIT 30`)).rows);
    res.json({ current:history[0] ?? null,history });
  });
  app.post('/api/v1/merchant/orders/:id/accept',allow(...orderMerchant),async (req,res) => {
    const id = fulfilmentInput(z.uuid(),req.params.id);
    const user: OrderActor = res.locals.user;
    await tenant(user.organization_id,async c => {
      const { rows: [{ code }] } = await c.query('SELECT merchant_accept_order($1,$2,$3) AS code',[id,user.user_id,res.locals.rid]);
      fulfilmentResult(code);
    });
    res.status(204).end();
  });
}

export async function expireOrders(pool: Pool, now: Date) {
  const { rows: [{ count }] } = await pool.query<{ count: number }>('SELECT expire_unaccepted_orders($1) AS count',[now]);
  return count;
}

export async function markQuietShipments(pool: Pool, now: Date) {
  const { rows: [{ count }] } = await pool.query<{ count: number }>('SELECT mark_quiet_shipments($1) AS count',[now]);
  return count;
}

export async function refreshMerchantScores(pool: Pool, now: Date) {
  const { rows:[{ count }] } = await pool.query<{ count:number }>('SELECT record_merchant_scores($1) AS count',[now]);
  return count;
}

export function startFulfilmentWorker(pool: Pool, clock: Clock, keepAlive = false) {
  async function tick() {
    try {
      const now = clock();
      while (await expireOrders(pool,now)===100) { /* drain open work in short transactions */ }
      while (await markQuietShipments(pool,now)===100) { /* drain quiet shipments */ }
      await refreshMerchantScores(pool,now);
    } catch (error) {
      console.error('Fulfilment worker',error instanceof Error ? error.name : 'Error');
    } finally {
      const timer=setTimeout(() => void tick(),60_000);
      if (!keepAlive) timer.unref();
    }
  }
  void tick();
}
