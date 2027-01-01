import type { Routes } from './route-access.js';

import type { RequestHandler, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import type { Tenant } from './database.js';
import type { ComparedOffer, SourcingComparison } from './sourcing-comparison.js';
import { loadComparison, parseSourcing, sourcingAudit, sourcingMissing, sourcingUser } from './sourcing.js';
import { registerReceiving } from './sourcing-receiving.js';

const uuid = z.string().uuid();
const message = z.string().trim().min(1).max(2000);
type Review = { quote_count: number; split: boolean; aggregated_paise: number; highest_score: boolean };
type AwardInput = { id: string; offer: ComparedOffer; comparison: SourcingComparison; reason: string; exception?: string };
type ApprovalRow = {
  id: string; award_id: string; status: string; comment: string | null; rfq_id: string; requester_id: string;
  total_paise: string; quote_id: string; quote_snapshot: ComparedOffer; review: Review; reason: string;
  reference: string; title: string; requester: string; exception_reason: string | null;
};

const approvalSql = `
  SELECT p.*,a.rfq_id,a.quote_id,a.quote_snapshot,a.review,a.reason,a.exception_reason,a.total_paise,r.requester_id,
    r.reference,r.title,u.full_name AS requester FROM approval p JOIN award a ON a.id=p.award_id
    JOIN rfq r ON r.id=a.rfq_id JOIN app_user u ON u.id=r.requester_id`;

async function memberLimit(c: PoolClient,userId: string) {
  const { rows: [member] } = await c.query<{ limit_paise: string }>(
    'SELECT limit_paise FROM sourcing_member WHERE user_id=$1',[userId]);
  return BigInt(member?.limit_paise ?? 0);
}

async function budgetLeft(c: PoolClient) {
  const { rows: [{ remaining }] } = await c.query<{ remaining: string }>(`
    SELECT greatest(0,b.lighting_budget_paise-coalesce((SELECT sum(a.total_paise) FROM purchase_order p
      JOIN award a ON a.id=p.award_id),0)) AS remaining FROM sourcing_budget b
    UNION ALL SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM sourcing_budget)`);
  return Number(remaining);
}

async function issueOrder(c: PoolClient, res: Response, awardId: string, offer: ComparedOffer) {
  const orgId = sourcingUser(res).organization_id;
  const { rows: [{ number }] } = await c.query<{ number: string }>(`
    WITH counter AS (
      INSERT INTO sourcing_po_counter (organization_id,next_number) VALUES ($1,2)
      ON CONFLICT (organization_id) DO UPDATE SET next_number=sourcing_po_counter.next_number+1
      RETURNING next_number-1 AS n
    )
    SELECT 'PO-' || extract(year FROM sourcing_clock() AT TIME ZONE 'Asia/Kolkata') || '-' ||
      lpad(n::text,greatest(4,length(n::text)),'0') AS number FROM counter`,[orgId]);
  const { rows: [order] } = await c.query<{ id: string; number: string }>(`INSERT INTO purchase_order
    (organization_id,award_id,number,accepted_terms,created_at) VALUES($1,$2,$3,$4,sourcing_clock()) RETURNING id,number`,
  [orgId,awardId,number,offer]);
  await sourcingAudit(c,res,'purchase_order.issue',order.id);
  return order;
}

export async function saveRecommendation(c: PoolClient,res: Response,input: AwardInput) {
  const { id, offer, comparison, reason, exception } = input;
  const user = sourcingUser(res);
  if ((await c.query(`SELECT 1 FROM purchase_order p JOIN award a ON a.id=p.award_id WHERE a.rfq_id=$1`,[id])).rowCount) {
    throw new CommerceError(409,'ALREADY_ORDERED','A purchase order already uses the accepted quotation.');
  }
  const { rows: [{ item_key }] } = await c.query<{ item_key: string }>('SELECT item_key FROM rfq_line WHERE rfq_id=$1',[id]);
  const item = item_key.trim().toLowerCase();
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[user.organization_id + ':' + item]);
  const { rows: [existing] } = await c.query<{ id: string; award_id: string; quote_id: string }>(`
    SELECT p.id,p.award_id,a.quote_id FROM approval p JOIN award a ON a.id=p.award_id
    WHERE a.rfq_id=$1 AND p.status='pending'`,[id]);
  if (existing?.quote_id === offer.id) {
    return { id: existing.award_id, total_paise: offer.total_paise, status: 'approval_required' as const, approval_id: existing.id };
  }
  const { rows: [{ earlier }] } = await c.query<{ earlier: string }>(`
    SELECT coalesce(sum(a.total_paise),0) AS earlier FROM award a JOIN rfq_line l ON l.rfq_id=a.rfq_id
    LEFT JOIN approval p ON p.award_id=a.id LEFT JOIN purchase_order o ON o.award_id=a.id
    WHERE a.rfq_id<>$1 AND lower(btrim(l.item_key))=$2 AND a.created_at BETWEEN sourcing_clock()-interval '14 days' AND sourcing_clock()
      AND (p.status='pending' OR o.id IS NOT NULL)`,[id,item]);
  const aggregated = BigInt(earlier) + BigInt(offer.total_paise);
  if (aggregated > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CommerceError(409,'AGGREGATE_LIMIT','The total exceeds the supported spending range.');
  }
  const review: Review = { quote_count: comparison.quotes.filter(q => !q.late).length,
    split: BigInt(earlier) > 0, aggregated_paise: Number(aggregated),
    highest_score: comparison.quotes.every(q => q.points <= offer.points) };
  if (existing) {
    await c.query("UPDATE approval SET status='superseded' WHERE id=$1",[existing.id]);
    await sourcingAudit(c,res,'approval.supersede',existing.id);
  }
  const { rows: [award] } = await c.query<{ id: string }>(`INSERT INTO award
    (organization_id,rfq_id,quote_id,reason,exception_reason,total_paise,quote_snapshot,review,created_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,sourcing_clock()) RETURNING id`,
  [user.organization_id,id,offer.id,reason,exception ?? null,offer.total_paise,offer,review]);
  await sourcingAudit(c,res,'award.recommend',award.id);
  if (existing || aggregated > await memberLimit(c,user.user_id)) {
    const { rows: [approval] } = await c.query<{ id: string }>(`
      INSERT INTO approval (organization_id,award_id) VALUES ($1,$2) RETURNING id`,[user.organization_id,award.id]);
    await sourcingAudit(c,res,'approval.request',approval.id);
    return { ...award, total_paise: offer.total_paise, status: 'approval_required' as const, approval_id: approval.id };
  }
  const order = await issueOrder(c,res,award.id,offer);
  return { ...award, total_paise: offer.total_paise, status: 'ordered' as const, order };
}

export function registerSourcingOrders(app: Routes, tenant: Tenant, allow: (...roles: string[]) => RequestHandler) {
  const company = allow('requester','approver');
  const run = <T>(res: Response, operation: (c: PoolClient) => Promise<T>) =>
    tenant(sourcingUser(res).organization_id,operation);

  app.get('/api/v1/approvals',company,async (_req,res) => {
    const user = sourcingUser(res);
    res.json(await run(res,async c => {
      const { rows } = await c.query<ApprovalRow>(approvalSql + ` WHERE $1 OR r.requester_id=$2
        ORDER BY p.status<>'pending',r.created_at DESC,p.id`,[user.roles.includes('approver'),user.user_id]);
      return { approvals: rows.map(row => ({ ...row,total_paise: Number(row.total_paise) })), budget_left_paise: await budgetLeft(c),
        approval_limit_paise: Number(await memberLimit(c,user.user_id)) };
    }));
  });

  const decision = z.object({ action: z.enum(['approve','reject','question','reply']), comment: message.optional() }).strict()
    .refine(d => d.action === 'approve' || !!d.comment,'Enter a comment.');
  app.post('/api/v1/approvals/:id/decision',company,async (req,res) => {
    const id = parseSourcing(uuid,req.params.id);
    const body = parseSourcing(decision,req.body);
    const user = sourcingUser(res);
    const result = await run(res,async c => {
      const { rows: [initial] } = await c.query<ApprovalRow>(approvalSql + ' WHERE p.id=$1',[id]);
      if (!initial) sourcingMissing();
      await c.query('SELECT id FROM rfq WHERE id=$1 FOR UPDATE',[initial.rfq_id]);
      const { rows: [approval] } = await c.query<ApprovalRow>(approvalSql + ' WHERE p.id=$1',[id]);
      const own = approval.requester_id === user.user_id;
      if (own && body.action === 'approve') {
        throw new CommerceError(403,'SELF_APPROVAL','You cannot approve your own request.');
      }
      if (body.action === 'reply' ? !own : !user.roles.includes('approver')) {
        throw new CommerceError(403,'FORBIDDEN','Your role does not allow this decision.');
      }
      if (approval.status !== 'pending') throw new CommerceError(409,'APPROVAL_CLOSED','This approval is closed.');
      if (body.action === 'question' || body.action === 'reply') {
        await c.query(`INSERT INTO approval_message(organization_id,approval_id,author_id,message,sent_at)
          VALUES ($1,$2,$3,$4,sourcing_clock())`,[user.organization_id,id,user.user_id,body.comment]);
        await sourcingAudit(c,res,'approval.' + body.action,id);
        return { status: 'pending' };
      }
      if (body.action === 'reject') {
        await c.query("UPDATE approval SET status='rejected',comment=$2,decided_by=$3 WHERE id=$1",[id,body.comment,user.user_id]);
        await sourcingAudit(c,res,'approval.reject',id);
        return { status: 'rejected' };
      }
      if (BigInt(approval.total_paise) > await memberLimit(c,user.user_id)) {
        throw new CommerceError(409,'APPROVER_LIMIT','This total is above your approval limit. The request remains open.');
      }
      const opened = await loadComparison(c,res,approval.rfq_id);
      if ('answerBy' in opened) throw new CommerceError(409,'QUOTE_CHANGED','A new recommendation is required.');
      const current = opened.comparison.quotes.find(q => q.id === approval.quote_id);
      if (!current) throw new CommerceError(409,'QUOTE_CHANGED','The supplier revised the quotation. Request a new approval.');
      if (new Date(current.valid_until) <= opened.asOf) {
        throw new CommerceError(409,'QUOTE_EXPIRED','The quotation expired. Ask the supplier to renew it.');
      }
      await c.query("UPDATE approval SET status='approved',comment=$2,decided_by=$3 WHERE id=$1",
        [id,body.comment ?? null,user.user_id]);
      await sourcingAudit(c,res,'approval.approve',id);
      return { status: 'approved', order: await issueOrder(c,res,approval.award_id,approval.quote_snapshot) };
    });
    res.json(result);
  });

  app.get('/api/v1/approvals/:id/messages',company,async (req,res) => {
    const id = parseSourcing(uuid,req.params.id);
    const user = sourcingUser(res);
    res.json(await run(res,async c => {
      const { rows: [approval] } = await c.query<ApprovalRow>(approvalSql + ' WHERE p.id=$1',[id]);
      if (!approval || (!user.roles.includes('approver') && approval.requester_id !== user.user_id)) sourcingMissing();
      return (await c.query(`SELECT m.id,u.full_name AS author,m.message,m.sent_at FROM approval_message m
        JOIN app_user u ON u.id=m.author_id WHERE approval_id=$1 ORDER BY m.sent_at,m.id`,[id])).rows;
    }));
  });
  registerReceiving(app,tenant,allow);
}
