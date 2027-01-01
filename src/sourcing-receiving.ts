import type { Routes } from './route-access.js';

import type { RequestHandler, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import type { Tenant } from './database.js';
import type { ComparedOffer } from './sourcing-comparison.js';
import { parseSourcing, sourcingAudit, sourcingMissing, sourcingUser } from './sourcing.js';

const uuid = z.string().uuid();
const quantity = z.number().int().min(0).max(1_000_000);

function inspection(offer: ComparedOffer, accepted: number, rejected: number, invoice: number | null) {
  const atPieceRate = (n: number) => {
    const pack = BigInt(offer.units_per_pack);
    return Number((2n * BigInt(n) * BigInt(offer.pack_price_paise) + pack) / (2n * pack));
  };
  const difference = invoice === null ? null : invoice - accepted;
  const complete = accepted + rejected === offer.quantity;
  return { ordered: offer.quantity, accepted, rejected, received: accepted + rejected, invoice,
    difference_pieces: difference,
    difference_paise: difference === null ? null : atPieceRate(Math.abs(difference)) * Math.sign(difference),
    accepted_goods_paise: atPieceRate(accepted), freight_paise: offer.freight_paise,
    payable_paise: complete && invoice !== null ? atPieceRate(Math.min(accepted,invoice)) + offer.freight_paise : null,
  };
}

type OrderRow = {
  id: string; number: string; accepted_terms: ComparedOffer; requester_id: string; rfq_id: string;
  reference: string; created_at: Date;
};
type Receipt = { id: string; accepted: number; rejected: number; rejection_reason: string | null; received_at: Date };
const ordersSql = `
  SELECT p.id,p.number,p.accepted_terms,p.created_at,r.requester_id,r.reference,r.id AS rfq_id
  FROM purchase_order p JOIN award a ON a.id=p.award_id JOIN rfq r ON r.id=a.rfq_id`;

async function readInspection(c: PoolClient,order: OrderRow) {
  const { rows: receipts } = await c.query<Receipt>(`
    SELECT id,accepted,rejected,rejection_reason,received_at FROM goods_receipt WHERE purchase_order_id=$1
    ORDER BY received_at,id`,[order.id]);
  const { rows: [invoice] } = await c.query<{ quantity: number }>(
    'SELECT quantity FROM sourcing_invoice WHERE purchase_order_id=$1',[order.id]);
  return { ...order, receipts, match: inspection(order.accepted_terms,receipts.reduce((n,r) => n+r.accepted,0),
    receipts.reduce((n,r) => n+r.rejected,0),invoice?.quantity ?? null) };
}

export function registerReceiving(app: Routes, tenant: Tenant, allow: (...roles: string[]) => RequestHandler) {
  const company = allow('requester','approver');
  const requester = allow('requester');
  const run = <T>(res: Response, operation: (c: PoolClient) => Promise<T>) =>
    tenant(sourcingUser(res).organization_id,operation);
  const base = '/api/v1/sourcing/orders';
  app.get(base,company,async (_req,res) => {
    res.json(await run(res,async c => (await c.query(ordersSql + ' ORDER BY p.created_at DESC,p.id')).rows));
  });
  app.get(base + '/supplier',allow('supplier'),async (_req,res) => {
    res.json(await run(res,async c => (await c.query('SELECT * FROM sourcing_supplier_orders()')).rows));
  });
  app.get(base + '/:id',company,async (req,res) => {
    const id = parseSourcing(uuid,req.params.id);
    res.json(await run(res,async c => {
      const { rows: [order] } = await c.query<OrderRow>(ordersSql + ' WHERE p.id=$1',[id]);
      if (!order) sourcingMissing();
      return readInspection(c,order);
    }));
  });

  const receipt = z.object({ accepted: quantity,rejected: quantity,rejection_reason: z.string().trim().min(1).max(2000).optional() })
    .strict().refine(r => r.accepted+r.rejected>0 && (r.rejected===0 || !!r.rejection_reason),
      'Enter received quantities and a reason for rejected pieces.');
  app.post(base + '/:id/receipts',requester,async (req,res) => {
    const id = parseSourcing(uuid,req.params.id);
    const key = parseSourcing(uuid,req.get('idempotency-key'));
    const body = parseSourcing(receipt,req.body);
    const updated = await run(res,async c => {
      const { rows: [order] } = await c.query<OrderRow>(ordersSql + ' WHERE p.id=$1 AND r.requester_id=$2',
        [id,sourcingUser(res).user_id]);
      if (!order) sourcingMissing();
      await c.query('SELECT id FROM rfq WHERE id=$1 FOR UPDATE',[order.rfq_id]);
      const { rows: [previous] } = await c.query<Receipt>(
        'SELECT accepted,rejected,rejection_reason FROM goods_receipt WHERE purchase_order_id=$1 AND request_key=$2',[id,key]);
      const current = await readInspection(c,order);
      if (previous) {
        if (previous.accepted !== body.accepted || previous.rejected !== body.rejected ||
          previous.rejection_reason !== (body.rejection_reason ?? null)) {
          throw new CommerceError(409,'RECEIPT_CONFLICT','This receipt key was used with different quantities or reasons.');
        }
        return current;
      }
      if (current.match.received + body.accepted + body.rejected > current.match.ordered) {
        throw new CommerceError(409,'RECEIPT_QUANTITY','The received quantity exceeds the purchase order.');
      }
      const { rows: [{ id: receiptId }] } = await c.query<{ id: string }>(`
        INSERT INTO goods_receipt (organization_id,purchase_order_id,accepted,rejected,rejection_reason,received_at,request_key)
        VALUES ($1,$2,$3,$4,$5,sourcing_clock(),$6) RETURNING id`,
      [sourcingUser(res).organization_id,id,body.accepted,body.rejected,body.rejection_reason ?? null,key]);
      await sourcingAudit(c,res,'goods_receipt.record',receiptId);
      return readInspection(c,order);
    });
    res.status(201).json(updated);
  });

  app.post(base + '/:id/invoice',requester,async (req,res) => {
    const id = parseSourcing(uuid,req.params.id);
    const body = parseSourcing(z.object({ quantity: quantity.min(1) }).strict(),req.body);
    const result = await run(res,async c => {
      const user = sourcingUser(res);
      const { rows: [order] } = await c.query<OrderRow>(ordersSql + ' WHERE p.id=$1 AND r.requester_id=$2',[id,user.user_id]);
      if (!order) sourcingMissing();
      await c.query('SELECT id FROM rfq WHERE id=$1 FOR UPDATE',[order.rfq_id]);
      const current = await readInspection(c,order);
      if (current.match.invoice === body.quantity) return current;
      if (current.match.invoice !== null) throw new CommerceError(409,'INVOICE_RECORDED','An invoice is already recorded.');
      await c.query('INSERT INTO sourcing_invoice VALUES ($1,$2,$3,sourcing_clock())',[user.organization_id,id,body.quantity]);
      await sourcingAudit(c,res,'invoice.record',id);
      return readInspection(c,order);
    });
    res.status(201).json(result);
  });
}
