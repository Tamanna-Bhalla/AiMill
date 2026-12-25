import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { signPayment } from '../src/checkout.js';
import { demo, seedDemo } from '../db/seed-demo.js';
import { assertTestDatabase } from './database.js';

if (!process.env.ADMIN_DATABASE_URL || !process.env.DATABASE_URL) throw new Error('Dedicated _test database URLs required');
const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const merchantPassword = 'test-merchant-password';
const buyerPassword = 'test-buyer-password';
const token = 'test-only-agent-credential-with-32-characters';
const paymentSecret = 'test-only-payment-secret-longer-than-32-characters';
const csv = await readFile(new URL('./fixtures/sahyadri-stock.csv', import.meta.url), 'utf8');
let clock = new Date('2026-12-15T03:42:00Z');
const server = createApp(pool, { now: () => clock, paymentSecret }).listen(0, '127.0.0.1');
let base: string;
let merchant: Record<string, string>;
let buyer: Record<string, string>;
let otherMerchant: Record<string, string>;

async function send(path: string, headers: Record<string, string>, body?: unknown, method = 'POST') {
  return fetch(base + path, body === undefined ? { headers } :
    { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
}

async function login(email: string, password: string) {
  const response = await send('/api/v1/auth/login', {}, { email, password });
  assert.equal(response.status, 200);
  return { cookie: response.headers.get('set-cookie')!.split(';')[0], 'x-csrf-token': (await response.json()).csrf_token };
}

const feed = (body: unknown) => send('/api/v1/merchant/feeds/csv', merchant, body);
const agent = (tool: string, args: unknown, id: string = randomUUID(), credential = token) => send('/agent/v1/tools/' + tool,
  { authorization: 'Bearer ' + credential }, { request_id: id, purpose: 'Case study', arguments: args });
const offerId = async (sku: string) => (await admin.query('SELECT id FROM offer WHERE sku=$1 AND organization_id=$2',
  [sku, demo.merchantOrgId])).rows[0].id as string;
async function issue(id: string) {
  const response = await send('/api/v1/agent-profiles/' + id + '/tokens', buyer, {});
  assert.equal(response.status, 201, await response.clone().text());
  return (await response.json()).token as string;
}
const search = async () => {
  const response = await agent('search_offers', { power_w: 750, category: 'mixer_grinder', deliver_to: '411038',
    deliver_by: '2026-12-19', max_landed_paise: 400000 });
  assert.equal(response.status, 200);
  return (await response.json()).offers as { offer_id: string; landed_paise: number }[];
};
const stock = async (sku: string) => (await admin.query('SELECT stock FROM offer WHERE sku=$1 AND organization_id=$2', [sku, demo.merchantOrgId])).rows[0].stock;
const stamp = () => clock.toISOString();
const amend = (sku: string, price: number, units: number, time: string) => {
  const lines = csv.trim().split(/\r?\n/);
  const row = lines.find(line => line.startsWith(sku + ','))!.split(',');
  row[4] = String(price);
  row[5] = String(units);
  row[7] = time;
  return [lines[0], row.join(',')].join('\n');
};

before(async () => {
  if (!server.listening) await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  base = `http://127.0.0.1:${address.port}`;
  await assertTestDatabase(admin, pool);
  await admin.query('TRUNCATE organization,login_attempt CASCADE');
  await seedDemo(admin, merchantPassword, buyerPassword, token, clock);
  const orgId = randomUUID();
  await admin.query("INSERT INTO organization(id,name) VALUES ($1,'Other Store')", [orgId]);
  await admin.query(`INSERT INTO app_user(organization_id,email,full_name,password_hash,roles)
    SELECT $1,'seller@other.example','Other Seller',password_hash,roles FROM app_user WHERE id=$2`, [orgId, demo.merchantId]);
  merchant = await login(demo.merchantEmail, merchantPassword);
  buyer = await login(demo.buyerEmail, buyerPassword);
  otherMerchant = await login('seller@other.example', merchantPassword);
});
after(async () => {
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  await Promise.all([pool.end(), admin.end()]);
});

test('T-05/17/18 CSV preview validates mapped rows and full feeds preserve current stock', async () => {
  const rows = csv.trim().split(/\r?\n/);
  const bad = [rows[0].replace('title', 'Product name'), rows[1], rows[2], rows[3].replace(',899,', ',-899,')].join('\n');
  const preview = await feed({ csv: bad, mapping: { title: 'Product name' } });
  assert.equal(preview.status, 200);
  const report = await preview.json();
  assert.equal(report.accepted, 2);
  assert.equal(report.rejected.length, 1);
  assert.equal(report.rejected[0].row, 4);
  assert.equal(report.rejected[0].field, 'price');
  assert.equal((await admin.query('SELECT count(*)::int AS count FROM offer')).rows[0].count, 0);
  assert.equal((await send('/api/v1/merchant/feeds/csv', buyer, { csv, preview: false })).status, 403);
  const publish = await feed({ csv, preview: false, mode: 'full' });
  assert.equal(publish.status, 200, JSON.stringify(await publish.clone().json()));
  assert.equal((await publish.json()).updated, 5);
  assert.equal((await (await feed({ csv, preview: false, mode: 'full' })).json()).duplicate, true);
  assert.equal((await feed({ csv: rows.slice(0, 3).join('\n'), preview: false, mode: 'full' })).status, 409);
  const stale = await feed({ csv: amend('VAYU-750-R3', 3599, 1, '2026-12-15T02:00:00Z'), preview: false });
  assert.equal((await stale.json()).ignored_older, 1);
  assert.equal(await stock('VAYU-750-R3'), 12);
  const offers = await search();
  assert.equal(offers.length, 1);
  assert.equal(offers[0].landed_paise, 349900);
  assert.equal((await agent('search_offers', { category: 'tv' })).status, 403);
});

test('T-04 only one request can reserve the last unit across human and agent callers', async () => {
  assert.equal((await feed({ csv: amend('VAYU-750-B3', 3499, 1, stamp()), preview: false })).status, 200);
  const id = await offerId('VAYU-750-B3');
  const offer = (await search()).find(hit => hit.offer_id === id);
  assert.ok(offer);
  const args = { offer_id: offer.offer_id, deliver_to: '411038' };
  const responses = await Promise.all([
    agent('create_quote', args),
    send('/api/v1/quotes', { ...buyer, 'idempotency-key': randomUUID() }, args),
  ]);
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
  assert.equal((await responses.find(r => r.status === 409)!.json()).error.code, 'RESERVED');
  assert.equal(await stock('VAYU-750-B3'), 1);
  clock = new Date(clock.getTime() + 16 * 60000);
});

test('T-03/10/11 approval is human-only, terms are revalidated, and repeated payment creates one order', async () => {
  const id = await offerId('VAYU-750-R3');
  const offer = (await search()).find(hit => hit.offer_id === id);
  assert.ok(offer);
  const args = { offer_id: offer.offer_id, deliver_to: '411038' };
  const key = randomUUID();
  const quoted = await agent('create_quote', args, key);
  assert.equal(quoted.status, 201, JSON.stringify(await quoted.clone().json()));
  const original = await quoted.json();
  assert.equal((await (await agent('create_quote', args, key)).json()).quote_id, original.quote_id);
  assert.equal((await agent('search_offers', { deliver_to: '411038', deliver_by: '2026-12-16', power_w: 750 }).then(r => r.json())).offers.length, 0);
  const requested = await agent('request_approval', { quote_id: original.quote_id });
  assert.equal(requested.status, 200);
  assert.equal((await requested.json()).approval_url, '/approve/' + original.quote_id);
  const spendState = async (id: string) => (await admin.query('SELECT state FROM agent_spend WHERE quote_id=$1', [id])).rows[0].state;
  assert.equal(await spendState(original.quote_id), 'open');
  const quotePath = '/api/v1/quotes/' + original.quote_id;
  const rejected = await send(quotePath + '/approve', { authorization: 'Bearer ' + token }, { approved_total_paise: 349900 });
  assert.equal(rejected.status, 403);
  assert.equal((await rejected.json()).error.code, 'HUMAN_REQUIRED');
  assert.equal((await send(quotePath + '/approve', merchant, { approved_total_paise: 349900 })).status, 403);
  assert.equal((await send(quotePath + '/approve', { cookie: buyer.cookie }, { approved_total_paise: 349900 })).status, 403);
  assert.equal((await send(quotePath, buyer)).status, 200);

  const approve = (path: string, amount: number) => send(path + '/approve', { ...buyer, 'idempotency-key': randomUUID() },
    { approved_total_paise: amount });
  assert.equal((await feed({ csv: amend('VAYU-750-R3', 3599, 12, stamp()), preview: false })).status, 200);
  const changed = await approve(quotePath, 349900);
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).error.code, 'PRICE_CHANGED');
  clock = new Date(clock.getTime() + 16 * 60000);
  const expired = await approve(quotePath, 349900);
  assert.equal(expired.status, 409);
  assert.equal((await expired.json()).error.code, 'QUOTE_EXPIRED');
  const refreshed = await send(quotePath + '/refresh', { ...buyer, 'idempotency-key': randomUUID() }, {});
  assert.equal(refreshed.status, 201, JSON.stringify(await refreshed.clone().json()));
  const fresh = await refreshed.json();
  assert.equal(fresh.total_paise, 359900);
  assert.equal(await spendState(original.quote_id), 'released');
  assert.equal(await spendState(fresh.quote_id), 'open');

  const approvedPath = '/api/v1/quotes/' + fresh.quote_id;
  const approval = await approve(approvedPath, 359900);
  assert.equal(approval.status, 200);
  const { payment_id } = await approval.json();
  assert.equal((await (await approve(approvedPath, 359900)).json()).payment_id, payment_id);
  assert.equal(await stock('VAYU-750-R3'), 12);

  const event = { event_id: randomUUID(), payment_id, status: 'paid' as const, amount_paise: 359900, occurred_at: stamp() };
  const deliver = (payload: typeof event, signature = signPayment(paymentSecret, payload)) =>
    send('/api/v1/integrations/payment-events', { 'x-payment-signature': signature }, payload);
  assert.equal((await deliver(event, '0'.repeat(64))).status, 401);
  assert.equal((await deliver({ ...event, amount_paise: 349900 })).status, 422);
  assert.equal((await deliver({ ...event, occurred_at: '2026-12-15T04:00:00.000Z' })).status, 401);
  const payments = await Promise.all([deliver(event), deliver(event), deliver({ ...event, event_id: randomUUID() })]);
  for (const response of payments) assert.equal(response.status, 200, JSON.stringify(await response.clone().json()));
  const orders = await Promise.all(payments.map(r => r.json()));
  assert.equal(new Set(orders.map(o => o.order_id)).size, 1);
  const orderId = orders[0].order_id;
  assert.equal((await send('/api/v1/payments/' + payment_id + '/simulate', buyer, {})).status, 200);
  assert.equal(await stock('VAYU-750-R3'), 11);
  assert.equal(await spendState(fresh.quote_id), 'spent');
  assert.equal((await admin.query('SELECT count(*)::int AS count FROM customer_order')).rows[0].count, 1);
  const portal = await send('/api/v1/merchant/orders', merchant);
  assert.equal((await portal.json()).orders[0].id, orderId);
  assert.equal((await send('/api/v1/merchant/orders/' + orderId, otherMerchant)).status, 404);
  assert.equal((await send('/api/v1/orders/' + orderId, buyer)).status, 200);
});

test('T-09 revocation ends all tokens, releases stock and cancels open requests including unsettled approvals', async () => {
  const credentials = await Promise.all([issue(demo.agentId), issue(demo.agentId)]);
  const call = (tool: string, args: unknown) => agent(tool, args, randomUUID(), credentials[0]);
  const args = { offer_id: await offerId('VAYU-750-B3'), deliver_to: '411038' };
  const quoted = await call('create_quote', args);
  assert.equal(quoted.status, 201, await quoted.clone().text());
  const { quote_id } = await quoted.json();
  const draft = await call('create_quote', { ...args, offer_id: await offerId('VAYU-750-R3') });
  assert.equal(draft.status, 201);
  const draftId = (await draft.json()).quote_id;
  assert.equal((await call('request_approval', { quote_id })).status, 200);
  const request = { ...buyer, 'idempotency-key': randomUUID() };
  const approvePath = '/api/v1/quotes/' + quote_id + '/approve';
  const approved = await send(approvePath, request, { approved_total_paise: 349900 });
  assert.equal(approved.status, 200);
  const { payment_id } = await approved.json();
  assert.equal((await send('/api/v1/quotes', request, args)).status, 409);
  const path = '/api/v1/agent-profiles/' + demo.agentId;
  const result = await send(path + '/revoke', buyer, {});
  assert.equal(result.status, 204);
  assert.equal((await send(path + '/revoke', buyer, {})).status, 204);
  assert.equal((await send(path + '/tokens', buyer, {})).status, 401);
  for (const credential of credentials) {
    const inactive = await agent('search_offers', {}, randomUUID(), credential);
    assert.equal(inactive.status, 401);
    assert.equal((await inactive.json()).error.code, 'PROFILE_INACTIVE');
  }
  assert.equal((await admin.query('SELECT 1 FROM agent_token WHERE profile_id=$1 AND revoked_at IS NULL', [demo.agentId])).rowCount, 0);
  assert.equal((await admin.query('SELECT 1 FROM quote WHERE id=ANY($1) AND cancelled_at IS NOT NULL', [[quote_id, draftId]])).rowCount, 2);
  const spend = await admin.query('SELECT state FROM agent_spend WHERE quote_id=$1', [quote_id]);
  assert.equal(spend.rows[0].state, 'released');
  assert.equal((await send('/api/v1/quotes', request, args)).status, 201);
  const payment = await send('/api/v1/payments/' + payment_id + '/simulate', buyer, {});
  assert.equal(payment.status, 409);
  assert.equal((await payment.json()).error.code, 'QUOTE_CANCELLED');
  assert.equal((await send(approvePath, request, { approved_total_paise: 349900 })).status, 409);
  assert.equal(await stock('VAYU-750-B3'), 1);
  assert.equal((await admin.query('SELECT 1 FROM customer_order WHERE quote_id=$1', [quote_id])).rowCount, 0);
});

test('only the owning buyer can edit profiles or issue credentials, and tokens expire after 30 minutes', async () => {
  await admin.query(`INSERT INTO app_user(organization_id,email,full_name,password_hash,roles)
    SELECT organization_id,'other@buyer.example','Other Buyer',password_hash,roles FROM app_user WHERE id=$1`, [demo.buyerId]);
  const anotherBuyer = await login('other@buyer.example', buyerPassword);
  const policy = { name: 'Evening assistant', scopes: ['catalogue.read'], categories: ['kettle'],
    order_limit_paise: 100000, month_limit_paise: 200000, expires_at: '2026-12-16T00:00:00Z' };
  const created = await send('/api/v1/agent-profiles', buyer, policy);
  assert.equal(created.status, 201, await created.clone().text());
  const profile = await created.json();
  assert.equal(profile.version, 1);
  const path = '/api/v1/agent-profiles/' + profile.id;
  assert.equal((await send(path + '/tokens', anotherBuyer, {})).status, 404);
  assert.equal((await send(path, anotherBuyer, { ...policy, version: 1 }, 'PUT')).status, 404);
  assert.equal((await send(path + '/versions', anotherBuyer)).status, 404);
  const changed = await send(path, { ...buyer }, { ...policy, version: 1, order_limit_paise: 90000 }, 'PUT');
  assert.equal(changed.status, 200, await changed.clone().text());
  assert.equal((await changed.json()).version, 2);
  assert.equal((await send(path, buyer, { ...policy, version: 1 }, 'PUT')).status, 409);
  const history = (await (await send(path + '/versions', buyer)).json()).versions;
  assert.deepEqual(history.map((version: { version: number; order_limit_paise: number }) =>
    [version.version, version.order_limit_paise]), [[2, 90000], [1, 100000]]);
  const issued = await send(path + '/tokens', buyer, {});
  assert.equal(issued.status, 201);
  assert.equal(issued.headers.get('cache-control'), 'no-store');
  const credential = await issued.json();
  assert.equal(Date.parse(credential.expires_at) - clock.getTime(), 30 * 60000);
  const headers = { authorization: 'Bearer ' + credential.token };
  const args = { request_id: randomUUID(), purpose: 'Search for a kettle', arguments: { category: 'kettle' } };
  assert.equal((await send('/agent/v1/tools/search_offers', headers, args)).status, 200);
  assert.equal((await send(path, headers, { ...policy, version: 2 }, 'PUT')).status, 403);
  clock = new Date(credential.expires_at);
  assert.equal((await send('/agent/v1/tools/search_offers', headers, args)).status, 401);
});
