import { boundary,type Routes } from './route-access.js';
import type { VerifySettlementToken } from './merchant-settlement.js';
import type { MerchantCodeDelivery } from './merchant-onboarding.js';
import type { CatalogueHelperProvider } from './catalogue-helper.js';
import type { SourcingModelProvider } from './sourcing-ai.js';
import type { ReturnPhotoLink } from './return-media.js';
import { buyerNextStep } from './order-support.js';
import type express from 'express';
import type pg from 'pg';
import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import { searchChips, searchInput, searchOffers } from './offer-search.js';
import { feedInput } from './feed-format.js';
import { confirmPrice, downloadFeedErrors, importFeed } from './feed-import.js';
import { runAgentCall } from './agent-gateway.js';
import {
  approveQuote, buyerQuote, createQuote, declineQuote, humanApprovalInput, paymentInput,
  quoteInput, quoteSummary, recordPartnerPayment, refreshQuote, reviewQuote, simulatePayment, verifyEventSignature, verifyPayment,
} from './checkout.js';
import { addAddress, addressInput, listAddresses } from './buyer-address.js';
import {
  agentIdentity, createProfile, issueToken, listProfiles, ownedProfile, profileActivity, profileHistory, profileInput, profileUpdate, revokeProfile, updateProfile,
  type Buyer,
} from './agent-profile.js';
import { limitChange, makeLimitCode } from './agent-limit-code.js';
import { connectAgent, consentDetails, consentInput } from './agent-consent.js';
import { recordRefund, refundInput, signRefund } from './refunds.js';
import { systemClock, type Clock } from './clock.js';
import type { Tenant } from './database.js';
import { fetchRemoteFeed, type FetchFeed } from './feed-remote.js';
import {
  activateFeed, activateFeedInput, createFeed, feedDetails, listFeeds, listFeedRuns, listPriceHolds, pauseFeed, runFeedInput,
  runFeedNow, runFilters, setupFeedInput, testFeed, testFeedInput,
} from './merchant-feed.js';
import { readFile } from 'node:fs/promises';
import { applySignedStock, registerStockKey, stockKeyInput, stockPath } from './signed-stock.js';
import { interpretBuyerQuery, mockBuyerModel, type BuyerModelProvider } from './buyer-interpreter.js';
import { interpretInput } from './buyer-query.js';
import { recordModelCalls, savedSearchPin } from './ai-calls.js';
import { recordSearch } from './search-history.js';

export interface CommerceOptions {
  now?: Clock;
  returnPhotoLink?: ReturnPhotoLink;
  deliverMerchantCode?: MerchantCodeDelivery;
  catalogueHelper?: CatalogueHelperProvider;
  sourcingModel?: SourcingModelProvider;
  verifyMerchantSettlementToken?: VerifySettlementToken;
  paymentSecret?: string;
  paymentSimulator?: boolean;
  fetchFeed?: FetchFeed;
  buyerModel?: BuyerModelProvider;
  deliverLimitCode?: (buyer: Buyer, code: string) => void | Promise<void>;
}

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

function key(req: express.Request) {
  return validate(keyInput, req.get('Idempotency-Key'));
}

export function registerCommerce(app: Routes, pool: pg.Pool, tenant: Tenant, allow: Allow, options: CommerceOptions) {
  const now = options.now ?? systemClock;
  const fetchFeed = options.fetchFeed ?? fetchRemoteFeed;
  const buyerModel = options.buyerModel ?? mockBuyerModel;
  const buyerSession = [allow(...buyerRoles)];
  const merchantSession = [allow(...merchantRoles)];

  app.post('/api/v1/merchant/offers/stock-key', allow('merchant_owner'), async (req, res) => {
    const merchant = human(res);
    const { public_key } = validate(stockKeyInput, req.body);
    await tenant(merchant.organization_id, c => registerStockKey(c, merchant, public_key, now(), res.locals.rid));
    res.status(204).end();
  });

  app.patch(stockPath, boundary('signed-stock'), async (req, res) => {
    const header = uuid.safeParse(req.get('x-merchant-id'));
    if (!header.success) throw new CommerceError(401, 'BAD_STOCK_SIGNATURE', 'The stock signature is invalid or expired.');
    const org = header.data;
    res.json(await tenant(org, c => applySignedStock(c, org, req.get('x-stock-timestamp'), req.get('x-stock-signature'), req.body, now())));
  });

  app.post('/api/v1/merchant/feeds/csv', ...merchantSession, async (req, res) => {
    const input = validate(feedInput, req.body);
    const org = human(res).organization_id;
    const report = await tenant(org, c => importFeed(c, org, input, now()));
    if (report.status === 'stopped') return void res.status(409).json({ ...report,
      error: { code: report.code, message: report.message, fields: [], request_id: res.locals.rid } });
    res.json(report);
  });

  app.post('/api/v1/merchant/feeds/price-holds/:id/confirm', ...merchantSession, async (req, res) => {
    const org = human(res).organization_id;
    const id = validate(uuid, req.params.id);
    res.json(await tenant(org, c => confirmPrice(c, org, id, now())));
  });

  app.get('/api/v1/merchant/feeds/runs/:id/errors', ...merchantSession, async (req, res) => {
    const org = human(res).organization_id;
    const id = validate(uuid, req.params.id);
    const csv = await tenant(org, c => downloadFeedErrors(c, id));
    res.set('Cache-Control','no-store').attachment('feed-errors.csv').type('text/csv').send(csv);
  });

  app.get('/api/v1/merchant/feeds/sample', ...merchantSession, async (_req, res) => {
    const sample = await readFile(new URL('../test/fixtures/sahyadri-stock.csv', import.meta.url));
    res.attachment('sahyadri-stock.csv').type('text/csv').send(sample);
  });

  app.get('/api/v1/merchant/feeds', ...merchantSession, async (_req, res) => {
    res.json({ feeds: await tenant(human(res).organization_id, listFeeds) });
  });

  app.get('/api/v1/merchant/feeds/runs', ...merchantSession, async (req, res) => {
    const filter = validate(runFilters, req.query);
    res.json({ runs: await tenant(human(res).organization_id, c => listFeedRuns(c, filter)) });
  });

  app.get('/api/v1/merchant/feeds/price-holds', ...merchantSession, async (_req, res) => {
    res.json({ holds: await tenant(human(res).organization_id, listPriceHolds) });
  });

  app.post('/api/v1/merchant/feeds', ...merchantSession, async (req, res) => {
    const org = human(res).organization_id;
    const input = validate(setupFeedInput, req.body);
    res.status(201).json(await tenant(org, c => createFeed(c, org, input, now(), fetchFeed)));
  });

  app.get('/api/v1/merchant/feeds/:id', ...merchantSession, async (req, res) => {
    const id = validate(uuid, req.params.id);
    res.json(await tenant(human(res).organization_id, c => feedDetails(c, id)));
  });

  app.post('/api/v1/merchant/feeds/:id/test', ...merchantSession, async (req, res) => {
    const org = human(res).organization_id;
    const id = validate(uuid, req.params.id);
    const { mapping } = validate(testFeedInput, req.body);
    res.json(await tenant(org, c => testFeed(c, org, id, mapping, now())));
  });

  app.post('/api/v1/merchant/feeds/:id/activate', ...merchantSession, async (req, res) => {
    const org = human(res).organization_id;
    const id = validate(uuid, req.params.id);
    const { schedule_minutes } = validate(activateFeedInput, req.body ?? {});
    res.json(await tenant(org, c => activateFeed(c, org, id, schedule_minutes, now, fetchFeed)));
  });

  app.post('/api/v1/merchant/feeds/:id/pause', ...merchantSession, async (req, res) => {
    const id = validate(uuid, req.params.id);
    await tenant(human(res).organization_id, c => pauseFeed(c, id));
    res.status(204).end();
  });

  app.post('/api/v1/merchant/feeds/:id/run', ...merchantSession, async (req, res) => {
    const org = human(res).organization_id;
    const id = validate(uuid, req.params.id);
    const { file } = validate(runFeedInput, req.body ?? {});
    res.json(await tenant(org, c => runFeedNow(c, org, id, file, now, fetchFeed)));
  });

  const inFlightSearches = new Map<string,ReturnType<typeof searchOffers>>();
  async function buyerSearch(org: string, filters: z.infer<typeof searchInput>, query?: string) {
    const time = now();
    // A simultaneous request with the exact same filters and clock can share the published catalogue read.
    const snapshot=JSON.stringify([time.getTime(),filters]);
    let running=inFlightSearches.get(snapshot);
    if (!running) {
      running=searchOffers(pool,filters,time).finally(()=>inFlightSearches.delete(snapshot));
      inFlightSearches.set(snapshot,running);
    }
    const results=await running;
    await tenant(org, c => recordSearch(c, org, filters, results, time, query));
    return results;
  }

  app.get('/api/v1/search', ...buyerSession, async (req, res) => {
    res.json(await buyerSearch(human(res).organization_id, validate(searchInput, req.query)));
  });

  app.post('/api/v1/search', ...buyerSession, async (req, res) => {
    const { filters, query } = validate(z.object({ filters: searchInput, query: z.string().max(300).optional() }).strict(), req.body);
    res.json(await buyerSearch(human(res).organization_id, filters, query));
  });

  app.post('/api/v1/search/interpret', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const input = validate(interpretInput, req.body);
    const pin = input.pin_code ?? await tenant(buyer.organization_id, c => savedSearchPin(c, buyer));
    const time = now();
    const { calls, filters, note, clarification } = await interpretBuyerQuery(input.query, time, pin, buyerModel);
    if (calls.length) await tenant(buyer.organization_id, c => recordModelCalls(c, buyer.organization_id, res.locals.rid, time, calls));
    res.json({ filters: { ...filters, max_landed_cost: filters.max_landed_paise === undefined ? undefined : filters.max_landed_paise / 100 },
      chips: searchChips(filters), note, clarification });
  });

  app.post('/agent/v1/tools/:tool', boundary('agent-token'), async (req, res) => {
    const identity = await agentIdentity(pool, req.get('authorization'), now());
    const result = await tenant(identity.organization_id, c =>
      runAgentCall(c, identity, typeof req.params.tool==='string'?req.params.tool:'', req.body, now, res.locals.rid));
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
    res.json(await tenant(buyer.organization_id, c => buyerQuote(c, buyer, id, now())));
  });

  app.post('/api/v1/quotes/:id/review', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const id = validate(uuid, req.params.id);
    res.json(await tenant(buyer.organization_id, c => reviewQuote(c, buyer, id, now(), res.locals.rid)));
  });

  app.post('/api/v1/quotes/:id/decline', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const id = validate(uuid, req.params.id);
    res.json(await tenant(buyer.organization_id, c => declineQuote(c, buyer, id, now(), res.locals.rid)));
  });

  app.get('/api/v1/addresses', ...buyerSession, async (_req, res) => {
    const buyer = human(res);
    res.json({ addresses: await tenant(buyer.organization_id, c => listAddresses(c, buyer)) });
  });

  app.post('/api/v1/addresses', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const input = validate(addressInput, req.body);
    res.status(201).json(await tenant(buyer.organization_id, c => addAddress(c, buyer, input)));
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
    const input = validate(humanApprovalInput, req.body);
    key(req);
    res.json(await tenant(buyer.organization_id,
      c => approveQuote(c, buyer, id, input, now(), res.locals.rid)));
  });

  app.post('/api/v1/payments/:id/simulate', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const id = validate(uuid, req.params.id);
    if (!options.paymentSecret || !options.paymentSimulator) throw new CommerceError(503, 'PAYMENT_DISABLED', 'The payment simulator is disabled.');
    const { status } = validate(z.object({ status: paymentInput.shape.status.default('paid') }).strict(), req.body ?? {});
    res.json(await tenant(buyer.organization_id, c => simulatePayment(c, buyer, id, now(), res.locals.rid, status)));
  });

  app.post('/api/v1/integrations/payment-events', boundary('signed-payment'), async (req, res) => {
    const secret = options.paymentSecret;
    if (!secret) throw new CommerceError(503, 'PAYMENT_DISABLED', 'The payment simulator is disabled.');
    const event = validate(paymentInput, req.body);
    const time = now();
    verifyPayment(secret, event, req.get('x-payment-signature'), time);
    const { rows: [owner] } = await pool.query('SELECT * FROM payment_owner($1)', [event.payment_id]);
    if (!owner) throw new CommerceError(404, 'PAYMENT_NOT_FOUND', 'Approved payment not found.');
    const result=await tenant(owner.organization_id,c=>recordPartnerPayment(c,owner.quote_id,event,time,res.locals.rid));
    if (result.error) throw result.error;
    res.json(result.payment);
  });

  app.post('/api/v1/integrations/refund-events', boundary('signed-refund'), async (req, res) => {
    const secret = options.paymentSecret;
    if (!secret) throw new CommerceError(503, 'PAYMENT_DISABLED', 'The payment adapter is disabled.');
    const event = validate(refundInput, req.body);
    const time = now();
    verifyEventSignature(signRefund(secret, event), req.get('x-payment-signature'), event.occurred_at, time);
    const { rows: [owner] } = await pool.query('SELECT refund_owner($1) AS organization_id', [event.order_id]);
    if (!owner?.organization_id) throw new CommerceError(404, 'ORDER_NOT_FOUND', 'Refund order not found.');
    res.json(await tenant(owner.organization_id, c => recordRefund(c, event, time, res.locals.rid)));
  });

  app.get('/api/v1/agent-profiles', ...buyerSession, async (_req, res) => {
    const buyer = human(res);
    res.json({ profiles: await tenant(buyer.organization_id, c => listProfiles(c, buyer, now())) });
  });

  app.get('/api/v1/agent-connect/:key', ...buyerSession, (req, res) => {
    res.json(consentDetails(validate(z.string(), req.params.key)));
  });

  app.post('/api/v1/agent-connect/:key', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const input = validate(consentInput, req.body);
    const agentKey = validate(z.string(), req.params.key);
    const result = await tenant(buyer.organization_id, c => connectAgent(c, buyer, agentKey, input, now(), res.locals.rid));
    res.set('Cache-Control', 'no-store').status(201).json(result);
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

  app.get('/api/v1/agent-profiles/:id/activity', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const id = validate(uuid, req.params.id);
    res.json({ activity: await tenant(buyer.organization_id, c => profileActivity(c, buyer, id)) });
  });

  app.post('/api/v1/agent-profiles/:id/limit-code', ...buyerSession, async (req, res) => {
    const buyer = human(res);
    const id = validate(uuid, req.params.id);
    const limits = validate(limitChange, req.body);
    const deliver = options.deliverLimitCode;
    if (!deliver) throw new CommerceError(503, 'CODE_DELIVERY_UNAVAILABLE', 'Code delivery is unavailable. You can still lower limits.');
    const result = await tenant(buyer.organization_id, async c => makeLimitCode(c, await ownedProfile(c, buyer, id, true), limits, now()));
    await deliver(buyer, result.code);
    res.set('Cache-Control', 'no-store').status(202).json({ expires_at: result.expires_at });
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
    res.json(await tenant(buyer.organization_id, c => revokeProfile(c, buyer, id, now(), res.locals.rid)));
  });

  const orderFields = `id,title,merchant,quantity,total_paise,arrival_date::text,status,created_at,accept_by,accepted_at,
    cancelled_at,cancel_reason,buyer_notice,(SELECT coalesce(jsonb_agg(jsonb_build_object('id',f.id,'state',f.state,'amount_paise',f.amount_paise)),'[]'::jsonb) FROM order_refund f WHERE f.order_id=customer_order.id) AS refunds,(SELECT count(*)::int FROM order_help h WHERE h.order_id=customer_order.id AND h.resolved_at IS NULL) AS help_count,(SELECT jsonb_build_object('tracking_number',s.tracking_number,'carrier',s.carrier,'state',s.state,'latest_event_at',s.latest_event_at,'quiet_at',s.quiet_at) FROM shipment s WHERE s.order_id=customer_order.id) AS shipment`;
  const merchantOrderSort = `CASE WHEN arrival_date<(nullif(current_setting('app.now',true),'')::timestamptz AT TIME ZONE 'Asia/Kolkata')::date
    AND status NOT IN ('cancelled','delivered') THEN 0 ELSE 1 END,arrival_date,created_at`;
  const orderRoutes = (base: string, session: express.RequestHandler[], merchant: boolean) => {
    const owner = merchant ? 'seller_organization_id' : 'buyer_id';
    app.get(base, ...session, async (_req, res) => {
      const buyer = human(res);
      const id = merchant ? buyer.organization_id : buyer.buyer_id;
      const { rows: orders } = await tenant(buyer.organization_id, c =>
        c.query(`SELECT ${orderFields} FROM customer_order WHERE ${owner}=$1 ORDER BY ${merchant ? merchantOrderSort : "created_at DESC"},id LIMIT 100`, [id]));
      res.json({ orders });
    });
    app.get(base + '/:id', ...session, async (req, res) => {
      const buyer = human(res);
      const id = validate(uuid, req.params.id);
      const order = await tenant(buyer.organization_id,async c => {
        const { rows: [row] } = await c.query(`SELECT ${orderFields} FROM customer_order WHERE id=$1 AND ${owner}=$2`,
          [id,merchant ? buyer.organization_id : buyer.buyer_id]);
        if (!row) throw new CommerceError(404,'NOT_FOUND','Order not found.');
        const { rows: events } = await c.query(`SELECT e.id,e.state,e.event_at FROM shipment_event e
          JOIN shipment s ON s.id=e.shipment_id WHERE s.order_id=$1 ORDER BY e.event_at,e.id`,[id]);
        const { rows: help } = await c.query('SELECT id,message,created_at FROM order_help WHERE order_id=$1 ORDER BY created_at,id',[id]);
        return { ...row,events,help,next_step:buyerNextStep[row.status],
          can_cancel:['placed','accepted','packed'].includes(row.status) && !row.shipment,can_return:row.status==='delivered' };
      });
      res.json(order);
    });
  };
  orderRoutes('/api/v1/orders', buyerSession, false);
  orderRoutes('/api/v1/merchant/orders', merchantSession, true);
}
