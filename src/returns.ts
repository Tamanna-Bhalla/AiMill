import type { Routes } from './route-access.js';

import { randomUUID } from 'node:crypto';
import express from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import type { Tenant } from './database.js';
import { fulfilmentInput,fulfilmentResult,orderBuyer,orderMerchant,type OrderAccess,type OrderActor } from './fulfilment.js';
import { photoType,type ReturnPhotoLink } from './return-media.js';

const reasons = ['damaged','wrong_item','missing_parts','changed_mind','defective'] as const;
const requestForm = z.object({
  quantity:z.number().int().min(1).max(100),reason:z.enum(reasons),solution:z.enum(['replace','refund','repair']),
  unopened:z.boolean().default(false),photo_id:z.uuid().optional(),
}).strict().refine(form=>!['damaged','wrong_item'].includes(form.reason) || !!form.photo_id,'Attach a JPG or PNG photo for this reason.');
const changeForm = z.object({
  action:z.enum(['approve','reject','send_replacement','close']),note:z.string().trim().min(1).max(2000).optional(),
  tracking_number:z.string().trim().min(1).max(80).optional(),
}).strict().refine(form=>(form.action!=='reject' || !!form.note) &&
  (form.action!=='send_replacement' || !!form.tracking_number),'Provide the decision reason or the replacement tracking number.');

const rowFields = `r.id,r.order_id,r.quantity,r.reason,r.solution,r.status,r.merchant_note,r.replacement_tracking,
    r.created_at,r.photo_id,o.title,
    (SELECT jsonb_build_object('id',f.id,'state',f.state,'amount_paise',f.amount_paise)
      FROM order_refund f WHERE f.return_request_id=r.id) AS refund`;

async function ownOrder(c: PoolClient,user: OrderActor,id: string) {
  const { rows:[order] } = await c.query<{ quantity:number; status:string; delivered_at:Date|null; stamp:Date }>(`
    SELECT o.quantity,o.status,s.latest_event_at AS delivered_at,nullif(current_setting('app.now',true),'')::timestamptz AS stamp
    FROM customer_order o LEFT JOIN shipment s ON s.order_id=o.id
    WHERE o.id=$1 AND o.organization_id=$2 AND o.buyer_id=$3`,[id,user.organization_id,user.user_id]);
  if (!order) throw new CommerceError(404,'NOT_FOUND','Order not found.');
  return order;
}

export function registerReturns(app: Routes,tenant: Tenant,allow: OrderAccess,photoLink?: ReturnPhotoLink) {
  const buyer=allow(...orderBuyer),merchant=allow(...orderMerchant);
  const base='/api/v1/orders/:id/returns';
  app.get(base,buyer,async (req,res) => {
    const orderId=fulfilmentInput(z.uuid(),req.params.id);
    const user: OrderActor=res.locals.user;
    res.json(await tenant(user.organization_id,async c => {
      const order=await ownOrder(c,user,orderId);
      const { rows }=await c.query(`SELECT ${rowFields} FROM return_request r JOIN customer_order o ON o.id=r.order_id
        WHERE r.order_id=$1 ORDER BY r.created_at DESC,r.id`,[orderId]);
      const deadline=order.delivered_at ? new Date(order.delivered_at.getTime()+7*86_400_000) : null;
      return { returns:rows,deadline,can_request:order.status==='delivered' && !!deadline && order.stamp<=deadline };
    }));
  });
  app.post(base+'/photo',buyer,express.raw({ type:()=>true,limit:'2mb',inflate:false }),async (req,res) => {
    const orderId=fulfilmentInput(z.uuid(),req.params.id);
    const user: OrderActor=res.locals.user;
    const photo=photoType(req.body);
    if (!photo) throw new CommerceError(422,'INVALID_PHOTO','Upload a JPG or PNG image of up to 2 MiB.');
    const id=await tenant(user.organization_id,async c => {
      const order=await ownOrder(c,user,orderId);
      if (order.status!=='delivered') throw new CommerceError(409,'RETURN_STATE','You can return this item after delivery.');
      if (!order.delivered_at || order.stamp.getTime()-order.delivered_at.getTime()>7*86_400_000) {
        throw new CommerceError(409,'RETURN_WINDOW','The seven-day return window has ended.');
      }
      const { rows:[file] }=await c.query(`INSERT INTO return_photo(organization_id,order_id,name,content_type,content,created_at)
        VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[user.organization_id,orderId,randomUUID()+'.'+photo.extension,photo.mime,req.body,order.stamp]);
      return file.id as string;
    });
    res.status(201).json({id});
  });
  app.post(base,buyer,async (req,res) => {
    const orderId=fulfilmentInput(z.uuid(),req.params.id);
    const key=fulfilmentInput(z.uuid(),req.get('idempotency-key'));
    const form=fulfilmentInput(requestForm,req.body);
    const user: OrderActor=res.locals.user;
    const result=await tenant(user.organization_id,async c => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,4))',[orderId]);
      const order=await ownOrder(c,user,orderId);
      const { rows:[prior] }=await c.query('SELECT * FROM return_request WHERE order_id=$1 AND request_key=$2',[orderId,key]);
      if (prior) {
        if (prior.quantity!==form.quantity || prior.reason!==form.reason || prior.solution!==form.solution ||
            prior.photo_id!==(form.photo_id ?? null) || prior.unopened!==form.unopened) {
          throw new CommerceError(409,'RETURN_CONFLICT','This request key was used for a different return.');
        }
        return { status:200,body:{id:prior.id,status:prior.status} };
      }
      if (order.status!=='delivered' || !order.delivered_at) throw new CommerceError(409,'RETURN_STATE','You can return this item after delivery.');
      if (order.stamp.getTime()-order.delivered_at.getTime()>7*86_400_000) {
        throw new CommerceError(409,'RETURN_WINDOW','The seven-day return window has ended.');
      }
      const { rows:[{ reserved }] }=await c.query(`SELECT coalesce(sum(quantity),0)::int AS reserved
        FROM return_request WHERE order_id=$1 AND status<>'rejected'`,[orderId]);
      if (reserved + form.quantity>order.quantity) throw new CommerceError(422,'RETURN_QUANTITY','The quantity exceeds the remaining returnable pieces.');
      if (form.photo_id && !(await c.query(`SELECT id FROM return_photo p WHERE p.id=$1 AND p.order_id=$2 AND NOT EXISTS
        (SELECT 1 FROM return_request r WHERE r.photo_id=p.id)`,[form.photo_id,orderId])).rowCount) {
        throw new CommerceError(422,'INVALID_PHOTO','This photo does not belong to this returnable order.');
      }
      const state=form.reason==='changed_mind' && form.unopened ? 'approved' : 'review';
      const { rows:[created] }=await c.query(`INSERT INTO return_request
        (organization_id,order_id,quantity,reason,solution,unopened,photo_id,status,request_key,created_at,updated_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) RETURNING id,status`,
      [user.organization_id,orderId,form.quantity,form.reason,form.solution,form.unopened,form.photo_id ?? null,state,key,order.stamp]);
      await c.query('INSERT INTO audit_event(organization_id,actor_id,action,request_id) VALUES ($1,$2,$3,$4)',
        [user.organization_id,user.user_id,'return.request.'+state,res.locals.rid]);
      return { status:201,body:created };
    });
    res.status(result.status).json(result.body);
  });

  const merchantBase='/api/v1/merchant/returns';
  app.get(merchantBase,merchant,async (_req,res) => {
    const user: OrderActor=res.locals.user;
    const rows=await tenant(user.organization_id,async c => (await c.query(`SELECT ${rowFields} FROM return_request r
      JOIN customer_order o ON o.id=r.order_id WHERE o.seller_organization_id=$1 ORDER BY r.created_at DESC,r.id LIMIT 100`,
    [user.organization_id])).rows);
    res.set('Cache-Control','no-store').json({returns:rows.map(({photo_id,...row}) => ({
      ...row,photo_attached:!!photo_id,photo_url:photo_id && photoLink ? photoLink(photo_id) : null,
    }))});
  });
  app.post(merchantBase+'/:id/decision',merchant,async (req,res) => {
    const id=fulfilmentInput(z.uuid(),req.params.id);
    const form=fulfilmentInput(changeForm,req.body);
    const user: OrderActor=res.locals.user;
    const { rows:[{code}] }=await tenant(user.organization_id,c => c.query<{code:string}>(
      'SELECT change_return($1,$2,$3,$4,$5,$6) AS code',[id,form.action,form.note ?? null,form.tracking_number ?? null,user.user_id,res.locals.rid]));
    fulfilmentResult(code);
    res.status(204).end();
  });
}
