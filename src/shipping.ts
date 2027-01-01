import type { Routes } from './route-access.js';

import type { Response } from 'express';
import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import type { Tenant } from './database.js';
import { fulfilmentInput,fulfilmentResult,orderMerchant,type OrderAccess,type OrderActor } from './fulfilment.js';

const partnerEvent = z.enum(['IN_TRANSIT','OUT_FOR_DELIVERY','DELIVERED','EXCEPTION']);
const mockAdapter = {
  state: { IN_TRANSIT:'on_the_way',OUT_FOR_DELIVERY:'out_for_delivery',DELIVERED:'delivered',EXCEPTION:'exception' },
} as const;

export function registerShipping(app: Routes,tenant: Tenant,allow: OrderAccess) {
  const auth = allow(...orderMerchant);
  const base = '/api/v1/merchant/orders/:id';
  async function command(res: Response,sql: string,args: unknown[]) {
    const user: OrderActor = res.locals.user;
    const { rows: [{ code }] } = await tenant(user.organization_id,c => c.query<{ code: string }>(
      sql,[...args,user.user_id,res.locals.rid]));
    if (code==='BAD_EVENT_TIME') throw new CommerceError(422,code,'Use an event time between dispatch and now.');
    fulfilmentResult(code);
    res.status(204).end();
  }
  app.post(base + '/pack',auth,async (req,res) =>
    command(res,'SELECT merchant_pack_order($1,$2,$3) AS code',[fulfilmentInput(z.uuid(),req.params.id)]));
  app.post(base + '/ship',auth,async (req,res) => {
    const form = fulfilmentInput(z.object({tracking_number:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/)}).strict(),req.body);
    await command(res,'SELECT merchant_ship_order($1,$2,$3,$4) AS code',[
      fulfilmentInput(z.uuid(),req.params.id),form.tracking_number]);
  });
  app.post(base + '/shipment-events',auth,async (req,res) => {
    const form = fulfilmentInput(z.object({status:partnerEvent,event_at:z.iso.datetime({offset:true})}).strict(),req.body);
    await command(res,'SELECT merchant_shipment_event($1,$2,$3,$4,$5,$6) AS code',[
      fulfilmentInput(z.uuid(),req.params.id),fulfilmentInput(z.uuid(),req.get('idempotency-key')),
      mockAdapter.state[form.status],form.event_at]);
  });
}
