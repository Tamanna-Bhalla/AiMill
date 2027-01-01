import type { Routes } from './route-access.js';


import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import type { Tenant } from './database.js';
import { fulfilmentInput,fulfilmentResult,orderBuyer,type OrderAccess,type OrderActor } from './fulfilment.js';

export const buyerNextStep: Record<string,string> = {
  placed:'The merchant is reviewing your order.',
  accepted:'The merchant will pack your order.',
  packed:'The parcel is packed and waiting to leave.',
  shipped:'Follow the tracking updates for the next delivery step.',
  delivered:'Your parcel was delivered. You can ask for help or start a return.',
  cancelled:'This order was cancelled.',
};

export function registerOrderSupport(app: Routes,tenant: Tenant,allow: OrderAccess) {
  const auth = allow(...orderBuyer);
  const base = '/api/v1/orders/:id';
  app.post(base + '/cancel',auth,async (req,res) => {
    const id = fulfilmentInput(z.uuid(),req.params.id);
    const user: OrderActor = res.locals.user;
    const { rows: [{ code }] } = await tenant(user.organization_id,c => c.query<{ code: string }>(
      'SELECT buyer_cancel_order($1,$2,$3) AS code',[id,user.user_id,res.locals.rid]));
    if (code==='RETURN_INSTEAD') {
      res.status(409).json({error:{code,message:'The parcel has left. Start a return after delivery.',
        fields:[],request_id:res.locals.rid,return_path:'/orders/'+id+'#return'}});
      return;
    }
    fulfilmentResult(code);
    res.status(204).end();
  });
  app.post(base + '/help',auth,async (req,res) => {
    const id = fulfilmentInput(z.uuid(),req.params.id);
    const body = fulfilmentInput(z.object({message:z.string().trim().min(1).max(2000)}).strict(),req.body);
    const user: OrderActor = res.locals.user;
    const task = await tenant(user.organization_id,async c => {
      const { rows: [row] } = await c.query(`INSERT INTO order_help(organization_id,order_id,message,created_at)
        SELECT o.organization_id,o.id,$3,nullif(current_setting('app.now',true),'')::timestamptz
        FROM customer_order o WHERE o.id=$1 AND o.buyer_id=$2 AND o.organization_id=$4 RETURNING id`,
      [id,user.user_id,body.message,user.organization_id]);
      if (!row) throw new CommerceError(404,'NOT_FOUND','Order not found.');
      await c.query('INSERT INTO audit_event(organization_id,actor_id,action,request_id) VALUES ($1,$2,$3,$4)',
        [user.organization_id,user.user_id,'order.help',res.locals.rid]);
      return row;
    });
    res.status(201).json(task);
  });
}
