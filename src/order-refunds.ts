import type { Routes } from './route-access.js';


import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import type { Tenant } from './database.js';
import { fulfilmentInput,fulfilmentResult,orderBuyer,orderMerchant,type OrderAccess,type OrderActor } from './fulfilment.js';

export function refundAmount(terms: {
  unit: number; ordered: number; quantity: number; priorQuantity: number; discount: number;
  delivery: number; deliveryCredited: number; returnCost: number; sellerFault: boolean;
}) {
  const {unit,ordered,quantity,priorQuantity,discount,delivery,deliveryCredited,returnCost,sellerFault}=terms;
  const share = Math.round(discount*(priorQuantity+quantity)/ordered) - Math.round(discount*priorQuantity/ordered);
  const deliveryCredit = sellerFault ? Math.max(0,delivery-deliveryCredited) : 0;
  return { amount:Math.max(0,quantity*unit-share+deliveryCredit-(sellerFault ? 0 : returnCost)),deliveryCredit };
}

export function refundTooHigh(available: number) {
  const possible=Math.max(0,available);
  return new CommerceError(422,'REFUND_TOO_HIGH','The maximum remaining refund is Rs '+(possible/100).toFixed(2)+'.',
    {possible_paise:possible});
}

export function registerOrderRefunds(app: Routes,tenant: Tenant,allow: OrderAccess) {
  app.post('/api/v1/orders/:id/returns/:returnId/refund',allow(...orderBuyer),async (req,res) => {
    const orderId=fulfilmentInput(z.uuid(),req.params.id);
    const returnId=fulfilmentInput(z.uuid(),req.params.returnId);
    const actor: OrderActor=res.locals.user;
    const refund=await tenant(actor.organization_id,async c => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,3))',[orderId]);
      const { rows:[item] }=await c.query(`
        SELECT r.reason,r.quantity,r.status,r.solution,o.total_paise,o.refund_allocated_paise,o.quantity AS ordered,
          q.unit_price_paise,q.delivery_paise,q.return_cost_paise FROM return_request r
        JOIN customer_order o ON o.id=r.order_id JOIN quote q ON q.id=o.quote_id
        WHERE r.id=$1 AND o.id=$2 AND o.buyer_id=$3 AND o.organization_id=$4`,[returnId,orderId,actor.user_id,actor.organization_id]);
      if (!item) throw new CommerceError(404,'NOT_FOUND','Return not found.');
      const { rows:[existing] }=await c.query('SELECT id,state,amount_paise FROM order_refund WHERE return_request_id=$1',[returnId]);
      if (existing) return existing;
      if (item.solution!=='refund' || item.status!=='approved') {
        throw new CommerceError(409,'RETURN_STATE','The return needs approval before you can request a refund.');
      }
      const { rows:[used] }=await c.query(`SELECT coalesce(sum(r.quantity),0)::int AS quantity,
        coalesce(sum(f.delivery_credit_paise),0)::int AS delivery FROM order_refund f
        LEFT JOIN return_request r ON r.id=f.return_request_id WHERE f.order_id=$1`,[orderId]);
      const earned=refundAmount({unit:item.unit_price_paise,ordered:item.ordered,quantity:item.quantity,priorQuantity:used.quantity,
        discount:Math.max(0,item.ordered*item.unit_price_paise+item.delivery_paise-item.total_paise),
        delivery:item.delivery_paise,deliveryCredited:used.delivery,returnCost:item.return_cost_paise,sellerFault:item.reason!=='changed_mind'});
      const available=item.total_paise-item.refund_allocated_paise;
      if (earned.amount>available) throw refundTooHigh(available);
      if (!earned.amount) throw new CommerceError(422,'NO_REFUND_DUE','The stated return cost covers the amount refundable.');
      try {
        const { rows:[created] }=await c.query(`INSERT INTO order_refund
          (id,organization_id,order_id,amount_paise,requested_at,state,return_request_id,delivery_credit_paise)
          VALUES (gen_random_uuid(),$1,$2,$3,nullif(current_setting('app.now',true),'')::timestamptz,'requested',$4,$5)
          RETURNING id,state,amount_paise`,[actor.organization_id,orderId,earned.amount,returnId,earned.deliveryCredit]);
        await c.query('INSERT INTO audit_event(organization_id,actor_id,action,request_id) VALUES($1,$2,$3,$4)',
          [actor.organization_id,actor.user_id,'refund.request',res.locals.rid]);
        return created;
      } catch (error) {
        if (error && typeof error==='object' && 'constraint' in error && error.constraint==='refund_paid_cap') {
          throw refundTooHigh(available);
        }
        throw error;
      }
    });
    res.status(201).json(refund);
  });
  app.post('/api/v1/merchant/refunds/:id/action',allow(...orderMerchant),async (req,res) => {
    const id=fulfilmentInput(z.uuid(),req.params.id);
    const body=fulfilmentInput(z.object({action:z.enum(['approve','send'])}).strict(),req.body);
    const user: OrderActor=res.locals.user;
    const { rows:[{code}] }=await tenant(user.organization_id,c => c.query<{code:string}>(
      'SELECT advance_merchant_refund($1,$2,$3,$4) AS code',[id,body.action,user.user_id,res.locals.rid]));
    fulfilmentResult(code);
    res.status(204).end();
  });
}
