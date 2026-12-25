import type express from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { CommerceError, feedInput, importFeed, searchInput, searchOffers } from './catalogue.js';
import {
  agentInput, approveQuote, buyerQuote, createQuote, humanApprovalInput, paymentInput,
  quoteInput, quoteSummary, recordPayment, refreshQuote, requestApproval, requestApprovalInput, simulatePayment, verifyPayment,
} from './checkout.js';
import {
  activeAgent, agentIdentity, createProfile, issueToken, listProfiles, profileHistory, profileInput, profileUpdate, updateProfile,
  type Buyer,
} from './agent-profile.js';

export interface CommerceOptions {
  now?: () => Date;
  paymentSecret?: string;
}

type Tenant = <T>(organizationId: string, operation: (client: pg.PoolClient) => Promise<T>) => Promise<T>;
type Allow = (...roles: string[]) => express.RequestHandler;

const buyerRoles = ['consumer'];
const merchantRoles = ['merchant_owner', 'catalogue_manager'];
const uuid = z.uuid();
const keyInput = z.string().trim().min(1).max(128);

function validate<T>(schema: z.ZodType<T>, data: unknown) {
  const result = schema.safeParse(data);
  if (!result.success) throw new CommerceError(400, 'BAD_REQUEST', result.error.issues[0].message);
  return result.data;
}

function human(res: express.Response): Buyer {
  const user = res.locals.user;
  return { buyer_id: user.user_id, organization_id: user.organization_id };
}

const humanOnly: express.RequestHandler = (req, _res, next) => {
  if (req.get('authorization')) throw new CommerceError(403, 'HUMAN_REQUIRED', 'Use a human browser session.');
  next();
};

function key(req: express.Request) {
  return validate(keyInput, req.get('Idempotency-Key'));
}

export function registerCommerce(app: express.Express, pool: pg.Pool, tenant: Tenant, allow: Allow, options: CommerceOptions) {
  const now = options.now ?? (() => new Date());
  const buyerSession = [humanOnly, allow(...buyerRoles)];
  const merchantSession = [humanOnly, allow(...merchantRoles)];

  app.post('/api/v1/merchant/feeds/csv', ...merchantSession, async (req, res) => {
    const input = validate(feedInput, req.body);
    const org = human(res).organization_id;
    res.json(await tenant(org, c => importFeed(c, org, input, now())));
  });

  app.get('/api/v1/search', ...buyerSession, async (req, res) => {
    res.json({ offers: await searchOffers(pool, validate(searchInput, req.query), now()) });
  });

  app.post('/agent/v1/tools/:tool', async (req, res) => {
    const scope = new Map([
      ['search_offers', 'catalogue.read'], ['create_quote', 'quote.create'], ['request_approval', 'order.request'],
    ]).get(req.params.tool);
    if (!scope) throw new CommerceError(404, 'NOT_FOUND', 'Agent tool not found.');
    const identity = await agentIdentity(pool, req.get('authorization'), now());
    const input = validate(agentInput, req.body);
    const result = await tenant(identity.organization_id, async c => {
      const time = now();
      const agent = await activeAgent(c, identity, identity.id, time, identity.token_id);
      if (!agent.scopes.includes(scope)) throw new CommerceError(403, 'SCOPE_MISSING', 'The agent profile lacks this scope.');
      if (scope === 'catalogue.read') {
        const filter = input.arguments as { category?: unknown } | undefined;
        if (typeof filter?.category === 'string' && !agent.categories.includes(filter.category)) {
          throw new CommerceError(403, 'CATEGORY_NOT_ALLOWED', 'This agent cannot search that category.');
        }
        return { status: 200, body: { offers: await searchOffers(c, validate(searchInput, input.arguments), time, agent.categories) } };
      }
      if (scope === 'quote.create') {
        const result = await createQuote(c, agent, validate(quoteInput, input.arguments),
          `agent:${agent.id}:${input.request_id}`, time, res.locals.rid, agent);
        return { status: result.created ? 201 : 200, body: quoteSummary(result.quote) };
      }
      const args = validate(requestApprovalInput, input.arguments);
      return { status: 200, body: await requestApproval(c, agent, args.quote_id, time, res.locals.rid) };
    });
    res.status(result.status).json(result.body);
  });

  app.post('/api/v1/quotes', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const input = validate(quoteInput, req.body);
    const idempotencyKey = key(req);
    const result = await tenant(buyer.organization_id, c => createQuote(c, buyer, input, `buyer:${idempotencyKey}`, now(), res.locals.rid));
    res.status(result.created ? 201 : 200).json(quoteSummary(result.quote));
  });

  app.get('/api/v1/quotes/:id', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const id = validate(uuid, req.params.id);
    res.json(await tenant(buyer.organization_id, c => buyerQuote(c, buyer, id)));
  });

  app.post('/api/v1/quotes/:id/refresh', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const id = validate(uuid, req.params.id);
    const idempotencyKey = key(req);
    const result = await tenant(buyer.organization_id, c => refreshQuote(c, buyer, id, idempotencyKey, now(), res.locals.rid));
    res.status(result.created ? 201 : 200).json(quoteSummary(result.quote));
  });

  app.post('/api/v1/quotes/:id/approve', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const id = validate(uuid, req.params.id);
    const { approved_total_paise } = validate(humanApprovalInput, req.body);
    key(req);
    res.json(await tenant(buyer.organization_id,
      c => approveQuote(c, buyer, id, approved_total_paise, now(), res.locals.rid)));
  });

  app.post('/api/v1/payments/:id/simulate', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const id = validate(uuid, req.params.id);
    if (!options.paymentSecret) throw new CommerceError(503, 'PAYMENT_DISABLED', 'The payment simulator is disabled.');
    res.json(await tenant(buyer.organization_id, c => simulatePayment(c, buyer, id, now(), res.locals.rid)));
  });

  app.post('/api/v1/integrations/payment-events', async (req, res) => {
    const secret = options.paymentSecret;
    if (!secret) throw new CommerceError(503, 'PAYMENT_DISABLED', 'The payment simulator is disabled.');
    const event = validate(paymentInput, req.body);
    const time = now();
    verifyPayment(secret, event, req.get('x-payment-signature'), time);
    const { rows: [owner] } = await pool.query('SELECT * FROM payment_owner($1)', [event.payment_id]);
    if (!owner) throw new CommerceError(404, 'PAYMENT_NOT_FOUND', 'Approved payment not found.');
    res.json(await tenant(owner.organization_id, c => recordPayment(c, owner.quote_id, event, time, res.locals.rid)));
  });

  app.get('/api/v1/agent-profiles', ...buyerSession, async (_req, res) => {
    const buyer = human(res);
    res.json({ profiles: await tenant(buyer.organization_id, c => listProfiles(c, buyer)) });
  });

  app.post('/api/v1/agent-profiles', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const policy = validate(profileInput, req.body);
    res.status(201).json(await tenant(buyer.organization_id, c => createProfile(c, buyer, policy, now(), res.locals.rid)));
  });

  app.put('/api/v1/agent-profiles/:id', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const id = validate(uuid, req.params.id);
    const policy = validate(profileUpdate, req.body);
    res.json(await tenant(buyer.organization_id, c => updateProfile(c, buyer, id, policy, now(), res.locals.rid)));
  });

  app.get('/api/v1/agent-profiles/:id/versions', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const id = validate(uuid, req.params.id);
    res.json({ versions: await tenant(buyer.organization_id, c => profileHistory(c, buyer, id)) });
  });

  app.post('/api/v1/agent-profiles/:id/tokens', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const id = validate(uuid, req.params.id);
    const token = await tenant(buyer.organization_id, c => issueToken(c, buyer, id, now(), res.locals.rid));
    res.set('Cache-Control', 'no-store').status(201).json(token);
  });

  app.post('/api/v1/agent-profiles/:id/revoke', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const id = validate(uuid, req.params.id);
    await tenant(buyer.organization_id, async c => {
      const changed = await c.query(`UPDATE agent_profile SET revoked_at=$1 WHERE id=$2 AND buyer_id=$3 AND revoked_at IS NULL`,
        [now(), id, buyer.buyer_id]);
      if (changed.rowCount) await c.query(`INSERT INTO audit_event(organization_id,actor_id,action,request_id)
        VALUES ($1,$2,'agent.revoke',$3)`, [buyer.organization_id, buyer.buyer_id, res.locals.rid]);
    });
    res.status(204).end();
  });

  const orderFields = 'id,title,merchant,quantity,total_paise,arrival_date::text,status,created_at';
  const orderRoutes = (base: string, session: express.RequestHandler[], merchant: boolean) => {
    const owner = merchant ? 'seller_organization_id' : 'buyer_id';
    app.get(base, ...session, async (_req, res) => {
      const buyer = human(res);
      const id = merchant ? buyer.organization_id : buyer.buyer_id;
      const { rows: orders } = await tenant(buyer.organization_id, c =>
        c.query(`SELECT ${orderFields} FROM customer_order WHERE ${owner}=$1 ORDER BY created_at DESC,id LIMIT 100`, [id]));
      res.json({ orders });
    });
    app.get(base + '/:id', ...session, async (req, res) => {
      const buyer = human(res);
      const id = validate(uuid, req.params.id);
      const { rows: [order] } = await tenant(buyer.organization_id, c =>
        c.query(`SELECT ${orderFields} FROM customer_order WHERE id=$1 AND ${owner}=$2`,
          [id, merchant ? buyer.organization_id : buyer.buyer_id]));
      if (!order) throw new CommerceError(404, 'NOT_FOUND', 'Order not found.');
      res.json(order);
    });
  };
  orderRoutes('/api/v1/orders', buyerSession, false);
  orderRoutes('/api/v1/merchant/orders', merchantSession, true);
}
