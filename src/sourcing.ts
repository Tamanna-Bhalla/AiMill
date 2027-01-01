import type { Routes } from './route-access.js';

import type { RequestHandler, Response } from 'express';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import { CommerceError } from './catalogue.js';
import type { Tenant } from './database.js';
import { compareSuppliers, type ComparisonRequest } from './sourcing-comparison.js';
import { registerSourcingOrders, saveRecommendation } from './sourcing-orders.js';
import { comparisonPdf, comparisonXlsx } from './sourcing-export.js';
import { recordModelCalls,type ModelCall } from './ai-calls.js';
import type { Clock } from './clock.js';
import { draftFromNeed,draftVersion,mockSourcingModel,writeComparison,writerVersion } from './sourcing-ai.js';

const uuid = z.string().uuid();
const timestamp = z.string().datetime({ offset: true });
const bounded = (max: number) => z.number().int().min(1).max(max);
const description = z.string().trim().min(1).max(200);
export const weights = z.object({
  price: z.number().int().min(0).max(100),
  speed: z.number().int().min(0).max(100),
  reliability: z.number().int().min(0).max(100),
}).strict().refine(w => w.price + w.speed + w.reliability === 100, 'Weights must total 100');

const requestSchema = z.object({
  title: description,
  item_key: description,
  quantity: bounded(1_000_000),
  attributes: z.array(z.object({ name: description, value: description }).strict()).min(3).max(30),
  deliveries: z.array(z.object({ destination: description, quantity: bounded(1_000_000) }).strict()).min(1).max(30),
  answer_by: timestamp,
  required_by: timestamp,
  weights,
}).strict().refine(r => new Set(r.attributes.map(a => a.name.toLowerCase())).size === r.attributes.length,
  'Use distinct attribute names').refine(r => r.deliveries.reduce((sum, d) => sum + d.quantity, 0) === r.quantity,
  'Delivery quantities must add up to the requested quantity');

export const termsSchema = z.object({
  quantity: bounded(1_000_000),
  units_per_pack: bounded(10_000),
  minimum_quantity: bounded(1_000_000),
  freight_paise: z.number().int().min(0).max(1_000_000_000),
  delivery_days: bounded(365),
  valid_until: timestamp,
  meets_specification: z.boolean(),
  steps: z.array(z.object({ minimum_quantity: bounded(1_000_000), pack_price_paise: bounded(1_000_000_000) })
    .strict()).min(1).max(30),
}).strict().refine(q => q.steps[0].minimum_quantity <= q.quantity && q.minimum_quantity <= q.quantity &&
  q.steps.every((step, i) => i === 0 || (step.minimum_quantity > q.steps[i - 1].minimum_quantity &&
    step.pack_price_paise <= q.steps[i - 1].pack_price_paise)), 'Check offered quantity, MOQ and price steps')
  .refine(q => q.quantity % q.units_per_pack === 0, 'Offered quantity must be a whole number of packs');
export type SupplierTerms = z.infer<typeof termsSchema>;

export type SourcingUser = { organization_id: string; user_id: string; roles: string[] };
export const sourcingUser = (res: Response): SourcingUser => res.locals.user;
export function parseSourcing<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new CommerceError(400, 'BAD_REQUEST', parsed.error.issues[0].message);
  return parsed.data;
}
export function sourcingMissing(): never {
  throw new CommerceError(404, 'NOT_FOUND', 'This sourcing record was not found.');
}
export async function sourcingAudit(c: PoolClient, res: Response, action: string, subject?: string) {
  const { organization_id, user_id } = sourcingUser(res);
  await c.query('INSERT INTO audit_event(organization_id,actor_id,action,request_id,sourcing_subject_id) VALUES($1,$2,$3,$4,$5)',
    [organization_id, user_id, action, res.locals.rid, subject ?? null]);
}

export type SupplierPrice = {
  id: string; supplier: string; supplier_id: string; reliability: number; version: number; submitted_at: Date; late: boolean;
  terms: SupplierTerms;
};

function sealed(res: Response, answerBy: Date) {
  res.status(403).json({ error: { code: 'SEALED_UNTIL', message: 'Quotations are sealed until ' + answerBy.toISOString(),
    fields: [], request_id: res.locals.rid, answer_by: answerBy } });
}


export async function loadComparison(c: PoolClient, res: Response, id: string, includeFreight = true): Promise<
  { answerBy: Date } | { comparison: ReturnType<typeof compareSuppliers>; asOf: Date }
> {
  const { rows: [{ opened_at: previouslyOpened } = {}] } = await c.query<{ opened_at: Date | null }>(
    'SELECT opened_at FROM rfq WHERE id=$1 FOR UPDATE',[id]);
  const { rows: [rfq] } = await c.query<{ answer_by: Date; sealed: boolean }>('SELECT * FROM sourcing_open($1)',[id]);
  if (!rfq) sourcingMissing();
  if (rfq.sealed) return { answerBy: rfq.answer_by };
  const result = await readComparison(c,id,includeFreight);
  if (!previouslyOpened && result.comparison.quotes.length) await sourcingAudit(c,res,'rfq.open',id);
  return result;
}

async function readComparison(c: PoolClient, id: string, includeFreight: boolean) {
  const { rows: [{ as_of, ...request }] } = await c.query<ComparisonRequest & { as_of: Date }>(`
    SELECT r.id,r.reference,r.title,l.quantity,r.price_weight,r.speed_weight,r.reliability_weight,
      (r.required_by AT TIME ZONE 'Asia/Kolkata')::date - (r.sent_at AT TIME ZONE 'Asia/Kolkata')::date AS required_days,
      sourcing_clock() AS as_of FROM rfq r JOIN rfq_line l ON l.rfq_id=r.id WHERE r.id=$1`,[id]);
  const { rows: quotes } = await c.query<SupplierPrice>('SELECT * FROM sourcing_prices($1,false)',[id]);
  return { comparison: compareSuppliers(request,quotes,as_of,includeFreight), asOf: as_of };
}

export function registerSourcing(app: Routes, tenant: Tenant, allow: (...roles: string[]) => RequestHandler,
  now: Clock, model=mockSourcingModel) {
  const base = '/api/v1/rfqs';
  const company = allow('requester', 'approver');
  const requester = allow('requester');
  const supplier = allow('supplier');
  const member = allow('requester', 'approver', 'supplier');
  const run = <T>(res: Response, operation: (c: PoolClient) => Promise<T>) =>
    tenant(sourcingUser(res).organization_id, operation);
  const record = (res: Response, task: string, version: string, attempt: Pick<ModelCall,'result'|'latency_ms'>) =>
    run(res,c=>recordModelCalls(c,sourcingUser(res).organization_id,res.locals.rid,now(),[{
      task,prompt_version:version,result:attempt.result,latency_ms:attempt.latency_ms,
      validation:{ok:attempt.result==='valid',issues:attempt.result==='invalid'?['invalid_suggestion']:[]},
    }]));

  app.get(base, company, async (_req, res) => {
    res.json(await run(res, async c => (await c.query(`
      SELECT r.*,l.quantity,l.item_key,l.attributes
      FROM rfq r JOIN rfq_line l ON l.rfq_id=r.id ORDER BY r.created_at DESC,r.id`)).rows));
  });
  app.get(base + '/suppliers', requester, async (_req, res) => {
    res.json(await run(res, async c => (await c.query('SELECT * FROM sourcing_suppliers()')).rows));
  });
  app.get(base + '/inbox', supplier, async (_req, res) => {
    res.json(await run(res, async c => (await c.query('SELECT * FROM sourcing_inbox()')).rows));
  });
  app.post(base + '/draft-suggestion', requester, async (req,res) => {
    const {need}=parseSourcing(z.object({need:z.string().trim().min(1).max(1000)}).strict(),req.body);
    const attempt=await draftFromNeed(model,need);
    if (attempt) await record(res,'rfq_drafter',draftVersion,attempt);
    res.set('Cache-Control','no-store').json({suggestion:attempt?.suggestion ?? null});
  });

  app.post(base, requester, async (req, res) => {
    const form = parseSourcing(requestSchema, req.body);
    const user = sourcingUser(res);
    const result = await run(res, async c => {
      const { rows: [{ valid }] } = await c.query(`SELECT $1::timestamptz >= sourcing_clock()+interval '24 hours'
        AND $2::timestamptz > $1::timestamptz AS valid`, [form.answer_by, form.required_by]);
      if (!valid) throw new CommerceError(400, 'BAD_DEADLINE', 'Allow at least 24 hours to answer, before the required date.');
      const { rows: [rfq] } = await c.query(`INSERT INTO rfq
        (organization_id,requester_id,title,created_at,answer_by,required_by,price_weight,speed_weight,reliability_weight)
        VALUES ($1,$2,$3,sourcing_clock(),$4,$5,$6,$7,$8) RETURNING id,reference`,
      [user.organization_id,user.user_id,form.title,form.answer_by,form.required_by,
        form.weights.price,form.weights.speed,form.weights.reliability]);
      await c.query('INSERT INTO rfq_line VALUES ($1,$2,$3,$4,$5)',
        [user.organization_id,rfq.id,form.item_key,form.quantity,JSON.stringify(form.attributes)]);
      await c.query(`INSERT INTO rfq_delivery(organization_id,rfq_id,destination,quantity)
        SELECT $1,$2,d.destination,d.quantity FROM jsonb_to_recordset($3::jsonb) AS d(destination text,quantity integer)`,
      [user.organization_id,rfq.id,JSON.stringify(form.deliveries)]);
      await sourcingAudit(c,res,'rfq.create',rfq.id);
      return rfq;
    });
    res.status(201).json(result);
  });

  app.post(base + '/:id/send', requester, async (req, res) => {
    const id = parseSourcing(uuid, req.params.id);
    const { suppliers } = parseSourcing(z.object({ suppliers: z.array(uuid).min(2).max(50) }).strict(), req.body);
    await run(res, async c => {
      if (!(await c.query('SELECT 1 FROM rfq WHERE id=$1 AND requester_id=$2', [id,sourcingUser(res).user_id])).rowCount)
        sourcingMissing();
      const { rows: [{ sent }] } = await c.query('SELECT sourcing_send($1,$2) AS sent', [id,suppliers]);
      if (!sent) throw new CommerceError(409, 'CANNOT_SEND', 'Check quantities, deadlines and active suppliers.');
      await sourcingAudit(c,res,'rfq.send',id);
    });
    res.status(204).end();
  });
  app.patch(base + '/:id/weights', requester, async (req, res) => {
    const id = parseSourcing(uuid, req.params.id);
    const w = parseSourcing(weights, req.body);
    await run(res, async c => {
      const { rows: [rfq] } = await c.query('SELECT opened_at FROM rfq WHERE id=$1 AND requester_id=$2 FOR UPDATE',
        [id,sourcingUser(res).user_id]);
      if (!rfq) sourcingMissing();
      if (rfq.opened_at) throw new CommerceError(409, 'WEIGHTS_LOCKED', 'The quotations have been opened.');
      await c.query('UPDATE rfq SET price_weight=$2,speed_weight=$3,reliability_weight=$4 WHERE id=$1',
        [id,w.price,w.speed,w.reliability]);
      await sourcingAudit(c,res,'rfq.weights',id);
    });
    res.status(204).end();
  });
  app.post(base + '/:id/quotes', supplier, async (req, res) => {
    const id = parseSourcing(uuid, req.params.id);
    const terms = parseSourcing(termsSchema, req.body);
    const quote = await run(res, async c => {
      const { rows: [{ valid }] } = await c.query('SELECT $1::timestamptz > sourcing_clock() AS valid', [terms.valid_until]);
      if (!valid) throw new CommerceError(400, 'BAD_DEADLINE', 'Quotation validity must be in the future.');
      const { rows: [q] } = await c.query('SELECT id,version,late,submitted_at FROM sourcing_submit($1,$2)', [id,terms]);
      if (!q) sourcingMissing();
      await sourcingAudit(c,res,q.version === 1 ? 'supplier_quote.submit' : 'supplier_quote.revise',q.id);
      return q;
    });
    res.status(201).json(quote);
  });
  app.get(base + '/:id/quotes/:quoteId', supplier, async (req, res) => {
    const id = parseSourcing(uuid, req.params.id);
    const quoteId = parseSourcing(uuid, req.params.quoteId);
    const result = await run(res, async c => {
      if (!(await c.query('SELECT id FROM supplier_quote WHERE id=$1 AND rfq_id=$2', [quoteId,id])).rowCount) sourcingMissing();
      const { rows: [rfq] } = await c.query('SELECT answer_by FROM sourcing_inbox() WHERE id=$1', [id]);
      const { rows: [quote] } = await c.query('SELECT * FROM sourcing_prices($1,true) WHERE id=$2', [id,quoteId]);
      return { answerBy: rfq.answer_by as Date, quote };
    });
    if (!result.quote) return sealed(res,result.answerBy);
    res.json(result.quote);
  });

  app.get(base + '/:id/comparison', company, async (req, res) => {
    const id = parseSourcing(uuid, req.params.id);
    const includeFreight = parseSourcing(z.enum(['0','1']).default('1'),req.query.freight) === '1';
    const result = await run(res, c => loadComparison(c,res,id,includeFreight));
    if ('answerBy' in result) return sealed(res,result.answerBy);
    res.json(result.comparison);
  });
  app.post(base + '/:id/comparison/suggestion', requester, async (req,res) => {
    const id=parseSourcing(uuid,req.params.id);
    const {freight}=parseSourcing(z.object({freight:z.boolean().default(true)}).strict(),req.body);
    const result=await run(res,async c=>{
      const {rows:[rfq]}=await c.query<{opened_at:Date|null;answer_by:Date;sealed:boolean}>(`
        SELECT opened_at,answer_by,sourcing_clock()<answer_by AS sealed FROM rfq WHERE id=$1`,[id]);
      if (!rfq) sourcingMissing();
      if (rfq.sealed) return {answerBy:rfq.answer_by};
      if (!rfq.opened_at) throw new CommerceError(409,'COMPARISON_NOT_OPEN','Open the comparison before requesting a suggestion.');
      return readComparison(c,id,freight);
    });
    if ('answerBy' in result) return sealed(res,result.answerBy!);
    const attempt=await writeComparison(model,result.comparison);
    await record(res,'comparison_writer',writerVersion,attempt);
    res.set('Cache-Control','no-store').json({sentences:attempt.sentences});
  });

  app.get(base + '/:id/export/:format',company,async (req,res) => {
    const id = parseSourcing(uuid,req.params.id);
    const format = parseSourcing(z.enum(['xlsx','pdf']),req.params.format);
    const result = await run(res,c => loadComparison(c,res,id));
    if ('answerBy' in result) return sealed(res,result.answerBy);
    const report = result.comparison;
    const download = format === 'pdf' ? comparisonPdf(report) : await comparisonXlsx(report);
    res.attachment(report.reference + '-comparison.' + format).send(download);
  });

  app.post(base + '/:id/award', requester, async (req, res) => {
    const id = parseSourcing(uuid,req.params.id);
    const body = parseSourcing(z.object({
      quote_id: uuid, reason: z.string().trim().min(10).max(2000),
      exception_reason: z.string().trim().min(10).max(2000).optional(),
    }).strict(),req.body);
    const user = sourcingUser(res);
    const result = await run(res, async c => {
      const { rows: [owned] } = await c.query('SELECT 1 FROM rfq WHERE id=$1 AND requester_id=$2 FOR UPDATE',
        [id,user.user_id]);
      if (!owned) sourcingMissing();
      const opened = await loadComparison(c,res,id);
      if ('answerBy' in opened) return opened;
      const { comparison } = opened;
      const offer = comparison.quotes.find(q => q.id === body.quote_id);
      if (!offer) throw new CommerceError(409,'QUOTE_CHANGED','Select the current quotation version.');
      if (new Date(offer.valid_until) <= opened.asOf) {
        throw new CommerceError(409,'QUOTE_EXPIRED','Ask the supplier to renew the quotation.');
      }
      if ((!offer.valid || comparison.one_supplier) && !body.exception_reason) {
        throw new CommerceError(400,'EXCEPTION_REASON_REQUIRED',
          comparison.one_supplier ? 'Explain why you are proceeding with one quotation.' : 'Explain why the unmet conditions are acceptable.');
      }
      const award = await saveRecommendation(c,res,{ id,offer,comparison,reason: body.reason,exception: body.exception_reason });
      return { award };
    });
    if ('answerBy' in result) return sealed(res,result.answerBy);
    res.status(201).json(result.award);
  });

  app.get(base + '/:id/questions', member, async (req, res) => {
    const id = parseSourcing(uuid, req.params.id);
    res.json(await run(res, async c => (await c.query('SELECT * FROM sourcing_questions($1)', [id])).rows));
  });
  const message = z.object({ message: z.string().trim().min(1).max(2000) }).strict();
  app.post(base + '/:id/questions', supplier, async (req, res) => {
    const id = parseSourcing(uuid, req.params.id);
    const body = parseSourcing(message,req.body);
    const question = await run(res, async c => {
      const { rows: [{ id: questionId }] } = await c.query('SELECT sourcing_ask($1,$2) AS id', [id,body.message]);
      if (!questionId) sourcingMissing();
      await sourcingAudit(c,res,'supplier_question.ask',questionId);
      return questionId;
    });
    res.status(201).json({ id: question });
  });
  app.post(base + '/:id/questions/:questionId/answer', requester, async (req, res) => {
    const id = parseSourcing(uuid,req.params.id);
    const questionId = parseSourcing(uuid,req.params.questionId);
    const body = parseSourcing(message,req.body);
    await run(res, async c => {
      const { rows: [{ answered }] } = await c.query('SELECT sourcing_answer($1,$2,$3) AS answered',
        [id,questionId,body.message]);
      if (!answered) sourcingMissing();
      await sourcingAudit(c,res,'supplier_question.answer',questionId);
    });
    res.status(204).end();
  });
  registerSourcingOrders(app,tenant,allow);
}
