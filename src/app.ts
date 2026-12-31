import express, { RequestHandler } from 'express';
import cookie from 'cookie-parser';
import helmet from 'helmet';
import argon2 from 'argon2';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import { registerCommerce, type CommerceOptions } from './commerce-routes.js';
import { systemClock } from './clock.js';
import { tenantTransactions } from './database.js';
import { stockPath } from './signed-stock.js';
import { registerFulfilment } from './fulfilment.js';
import { registerShipping } from './shipping.js';
import { registerOrderSupport } from './order-support.js';
import { registerReturns } from './returns.js';
import { registerOrderRefunds } from './order-refunds.js';
import { registerSourcing } from './sourcing.js';
import { registerMerchantOnboarding } from './merchant-onboarding.js';
import { registerCatalogueReview } from './catalogue-review.js';
import { registerCatalogueHelper } from './catalogue-helper.js';
import { registerMerchantSettlement } from './merchant-settlement.js';
import { registerOperations } from './operations.js';

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const fail = (res: express.Response, status: number, code: string, message: string, details?: Record<string,unknown>) =>
  res.status(status).json({ error: { code, message, fields: [], request_id: res.locals.rid, ...details } });

export function createApp(pool: pg.Pool, options: CommerceOptions = {}) {
  const app = express();
  const now = options.now ?? systemClock;
  const tenant = tenantTransactions(pool, now);
  app.use((_q, res, next) => { res.locals.rid = 'req_' + randomUUID(); next(); });
  app.use(helmet(), cookie());

  // Deny by default: a protected route must name the roles it allows.
  const requireSession = (roles: string[], missingStatus = 401): RequestHandler => async (req, res, next) => {
    if (req.get('authorization')) return void fail(res, 403, 'HUMAN_REQUIRED', 'Use a human browser session.');
    const { rows: [u] } = await pool.query('SELECT * FROM session_lookup($1,$2)', [sha(req.cookies.sid ?? ''), now()]);
    if (!u) return void fail(res, missingStatus, missingStatus === 403 ? 'FORBIDDEN' : 'UNAUTHENTICATED', 'Please sign in.');
    if (!u.roles.some((r: string) => roles.includes(r)) || (u.roles.includes('operator') && !roles.includes('operator'))) {
      return void fail(res, 403, 'FORBIDDEN', 'Your role does not allow this.');
    }
    if (req.method !== 'GET' && req.get('x-csrf-token') !== u.csrf) return void fail(res, 403, 'CSRF', 'Missing or wrong CSRF token.');
    res.locals.user = u; next();
  };
  const allow = (...roles: string[]) => requireSession(roles);
  app.use(['/api/v1/ops','/ops'], requireSession(['operator'],403));
  app.use('/api/v1/merchant/feeds', express.json({ limit: '15mb' }));
  app.use(stockPath, express.raw({ type: 'application/json', limit: '256kb', inflate: false }));
  app.use(express.json({ limit: '100kb' }));
  const ANY = ['consumer','merchant_owner','catalogue_manager','requester','approver','supplier','operator','org_admin'];

  const Login = z.object({ email: z.string().email(), password: z.string().min(1).max(200) }).strict();
  const dummy = argon2.hash('unused', { type: argon2.argon2id });

  app.post('/api/v1/auth/login', async (req, res) => {
    const body = Login.safeParse(req.body);
    if (!body.success) return void fail(res, 400, 'BAD_REQUEST', 'Email and password are required.');
    const email = body.data.email.toLowerCase();
    const ip = req.ip ?? req.socket.remoteAddress;
    const { rows: [{ allowed }] } = await pool.query('SELECT take_login_attempt($1,$2,$3) AS allowed', [email, ip, now()]);
    if (!allowed) return void fail(res, 423, 'LOGIN_LOCKED', 'Try again in 15 minutes.');
    const { rows: [u] } = await pool.query('SELECT * FROM login_lookup($1)', [email]);
    const ok = await argon2.verify(u?.password_hash ?? await dummy, body.data.password);
    if (!u || !ok) return void fail(res, 401, 'INVALID_LOGIN', 'Email or password is wrong.');
    const token = randomBytes(32).toString('base64url'), csrf = randomBytes(24).toString('base64url');
    await tenant(u.organization_id, async c => {
      await c.query("INSERT INTO session(token_hash,user_id,organization_id,csrf,expires_at) VALUES($1,$2,$3,$4,$5::timestamptz+interval '10 hours')",
        [sha(token), u.id, u.organization_id, csrf, now()]);
      await c.query('INSERT INTO audit_event(organization_id,actor_id,action,request_id) VALUES($1,$2,$3,$4)',
        [u.organization_id, u.id, 'session.create', res.locals.rid]);
      await c.query('SELECT clear_login_attempt($1, $2)', [email, ip]);
    });
    res.cookie('sid', token, { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', maxAge: 36_000_000 });
    res.json({ user: { id: u.id, name: u.full_name, roles: u.roles }, csrf_token: csrf });
  });

  app.get('/api/v1/me', allow(...ANY), (_q, res) => {
    const { user_id, organization_id, full_name, roles, csrf } = res.locals.user;
    res.json({ user_id, organization_id, full_name, roles, csrf_token: csrf });
  });
  app.post('/api/v1/auth/logout', allow(...ANY), async (req, res) => {
    await tenant(res.locals.user.organization_id, c => c.query('DELETE FROM session WHERE token_hash=$1', [sha(req.cookies.sid)]));
    res.clearCookie('sid').status(204).end();
  });
  app.get('/api/v1/org/users', allow('org_admin'), async (_q, res) => {
    const org = res.locals.user.organization_id;
    res.json(await tenant(org, async c => (await c.query('SELECT id,full_name,email,roles FROM app_user ORDER BY full_name')).rows));
  });

  registerCommerce(app, pool, tenant, allow, { ...options, now });
  registerFulfilment(app,tenant,allow);
  registerShipping(app,tenant,allow);
  registerOrderSupport(app,tenant,allow);
  registerReturns(app,tenant,allow,options.returnPhotoLink);
  registerOrderRefunds(app,tenant,allow);
  registerSourcing(app, tenant, allow, now, options.sourcingModel);
  registerMerchantOnboarding(app,pool,tenant,allow,now,options.deliverMerchantCode);
  registerCatalogueReview(app,pool,tenant,allow,now);
  registerCatalogueHelper(app,tenant,allow,now,options.catalogueHelper);
  registerMerchantSettlement(app,tenant,allow,now,options.deliverMerchantCode,options.verifyMerchantSettlementToken);
  registerOperations(app,tenant);

  app.use((_q, res) => void fail(res, 404, 'NOT_FOUND', 'Not found.'));
  app.use(((e, _q, res, _n) => {
    if (e instanceof CommerceError) return void fail(res, e.status, e.code, e.message, e.details);
    console.error(res.locals.rid, e.code ?? e.name);
    fail(res, e.status ?? 500, 'ERROR', 'The request failed.');
  }) as express.ErrorRequestHandler);
  return app;
}
