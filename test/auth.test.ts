import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import argon2 from 'argon2';
import { createApp } from '../src/app.js';
import { migrate } from '../db/migrate.js';
import { demo, seedDemo } from '../db/seed-demo.js';
import { assertTestDatabase } from './database.js';
import { caseStudyTime, runningClock } from '../src/clock.js';

if (!process.env.ADMIN_DATABASE_URL || !process.env.DATABASE_URL || !process.env.SHOP_APP_PASSWORD) {
  throw new Error('Tests require ADMIN_DATABASE_URL, DATABASE_URL, and SHOP_APP_PASSWORD for a dedicated _test database');
}
const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
let clock = caseStudyTime();
const server = createApp(pool, { now: () => clock }).listen(0);
const url = () => `http://127.0.0.1:${(server.address() as any).port}/api/v1`;
const PW = 'test-only-password';
const login = (email: string, password = PW) => fetch(url() + '/auth/login', { method: 'POST',
  headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
const cookieOf = (r: Response) => r.headers.get('set-cookie')!.split(';')[0];

before(async () => {
  await assertTestDatabase(admin, pool);
  await admin.query('TRUNCATE session,audit_event,app_user,organization,login_attempt CASCADE');
  const hash = await argon2.hash(PW, { type: argon2.argon2id });
  for (const [org, email, role] of [['A','a@x.test','org_admin'], ['B','b@x.test','org_admin'], ['A','c@x.test','consumer']])
    await admin.query(`WITH o AS (SELECT id FROM organization WHERE name=$1),
      n AS (INSERT INTO organization(name) SELECT $1 WHERE NOT EXISTS(SELECT 1 FROM o) RETURNING id)
      INSERT INTO app_user(organization_id,email,full_name,password_hash,roles)
      SELECT id,$2::text,$2::text,$3,ARRAY[$4] FROM (SELECT id FROM o UNION ALL SELECT id FROM n) x`, [org, email, hash, role]);
});
after(async () => { server.close(); await admin.end(); await pool.end(); });

test('an admin sees only their own organisation', async () => {
  const r = await fetch(url() + '/org/users', { headers: { cookie: cookieOf(await login('a@x.test')) } });
  assert.deepEqual((await r.json()).map((u: any) => u.email), ['a@x.test', 'c@x.test']);
});
test('row-level security returns nothing without a tenant', async () => {
  assert.equal((await pool.query('SELECT * FROM app_user')).rowCount, 0);
});
test('wrong role is 403, no session is 401', async () => {
  const cookie = cookieOf(await login('c@x.test'));
  assert.equal((await fetch(url() + '/org/users', { headers: { cookie } })).status, 403);
  assert.equal((await fetch(url() + '/org/users')).status, 401);
});
test('logout needs the CSRF token and ends the session', async () => {
  const r = await login('a@x.test'), cookie = cookieOf(r), { csrf_token } = await r.json();
  const out = (h: Record<string, string>) => fetch(url() + '/auth/logout', { method: 'POST', headers: h });
  assert.equal((await out({ cookie })).status, 403);
  assert.equal((await out({ cookie, 'x-csrf-token': csrf_token })).status, 204);
  assert.equal((await fetch(url() + '/me', { headers: { cookie } })).status, 401);
});
test('the application cannot rewrite audit history', async () => {
  await assert.rejects(pool.query('DELETE FROM audit_event'), /permission denied/);
});
test('sign-in locks after five failures', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await login('b@x.test', 'wrong')).status, 401);
  assert.equal((await login('b@x.test')).status, 423);
  const forwarded = await fetch(url() + '/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '192.0.2.10' },
    body: JSON.stringify({ email: 'b@x.test', password: PW }),
  });
  assert.equal(forwarded.status, 423);
  const count = await admin.query('SELECT failures FROM login_attempt WHERE email=$1', ['b@x.test']);
  assert.equal(count.rows[0].failures, 5);
  const other = await pool.query('SELECT take_login_attempt($1,$2,$3) AS allowed', ['b@x.test', '192.0.2.10', clock]);
  assert.equal(other.rows[0].allowed, true);
  clock = new Date(clock.getTime() + 15 * 60000);
  assert.equal((await login('b@x.test')).status, 200);
  assert.equal((await admin.query('SELECT 1 FROM login_attempt WHERE email=$1', ['b@x.test'])).rowCount, 0);
});

test('suspended and closed organizations receive the generic login failure', async () => {
  try {
    for (const status of ['suspended', 'closed']) {
      await admin.query("UPDATE organization SET status=$1 WHERE name='B'", [status]);
      const response = await login('b@x.test');
      assert.equal(response.status, 401);
      assert.equal((await response.json()).error.code, 'INVALID_LOGIN');
      assert.equal(response.headers.get('set-cookie'), null);
    }
  } finally {
    await admin.query("UPDATE organization SET status='active' WHERE name='B'");
  }
});

test('application role cannot list organizations or inspect session secrets', async () => {
  await assert.rejects(pool.query('SELECT * FROM organization'), /permission denied/);
  await assert.rejects(pool.query('SELECT csrf FROM session'), /permission denied/);
  assert.equal((await pool.query('SELECT token_hash FROM session')).rowCount, 0);
  assert.equal((await pool.query('DELETE FROM session')).rowCount, 0);
  const client = await pool.connect();
  try {
    const { rows: [a] } = await admin.query("SELECT id FROM organization WHERE name='A'");
    const { rows: [b] } = await admin.query("SELECT id FROM organization WHERE name='B'");
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.org', $1, true)", [a.id]);
    assert.ok((await client.query('SELECT token_hash FROM session')).rows.length > 0);
    await assert.rejects(client.query(`INSERT INTO session(token_hash,user_id,organization_id,csrf,expires_at)
      SELECT 'cross-tenant',id,$1,'unused',now() FROM app_user WHERE organization_id=$2`, [b.id, a.id]), /row-level security/);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

test('test DB guard rejects a connected database name without the suffix', async () => {
  const unsafe = { query: async () => ({ rows: [{ name: 'shopsherpa' }] }) } as unknown as pg.Pool;
  await assert.rejects(assertTestDatabase(unsafe), /does not end in _test/);
});

test('migration reruns preserve history and use the configured application password', async () => {
  const client = new pg.Client({ connectionString: process.env.ADMIN_DATABASE_URL });
  await client.connect();
  try {
    const before = await client.query('SELECT * FROM schema_migration ORDER BY name');
    await migrate(client, process.env.SHOP_APP_PASSWORD!);
    assert.deepEqual((await client.query('SELECT * FROM schema_migration ORDER BY name')).rows, before.rows);
    const app = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await app.connect();
    try {
      assert.equal((await app.query('SELECT current_user AS name')).rows[0].name, 'shop_app');
    } finally {
      await app.end();
    }
  } finally {
    await client.end();
  }
});

test('demo seed creates separate buyer, merchant and scoped profile without rotating on rerun', async () => {
  const token = 'test-only-agent-credential-with-32-characters';
  const time = new Date('2026-12-15T03:42:00Z');
  await seedDemo(admin, 'test-merchant-password', 'test-buyer-password', token, time);
  await seedDemo(admin, 'test-merchant-password', 'test-buyer-password', 'different-test-only-agent-credential', time);
  const { rows: [profile] } = await admin.query('SELECT * FROM agent_profile WHERE id=$1', [demo.agentId]);
  assert.equal(profile.organization_id, demo.buyerOrgId);
  assert.equal(profile.buyer_id, demo.buyerId);
  assert.deepEqual(profile.scopes, ['catalogue.read', 'quote.create', 'order.request']);
  assert.equal(profile.order_limit_paise, 400000);
  assert.equal(profile.month_limit_paise, 1000000);
  const { rows: tokens } = await admin.query('SELECT * FROM agent_token WHERE profile_id=$1', [demo.agentId]);
  assert.equal(tokens.length, 1);
  assert.equal(tokens[0].token_hash, (await import('node:crypto')).createHash('sha256').update(token).digest('hex'));
  assert.equal(tokens[0].expires_at.getTime() - tokens[0].issued_at.getTime(), 30 * 60000);
  assert.equal((await login(demo.buyerEmail, 'test-buyer-password')).status, 200);
  assert.equal((await login(demo.merchantEmail, 'test-merchant-password')).status, 200);
});

test('injected time drives the exact session deadline and demo clock elapsed time', async () => {
  const cookie = cookieOf(await login('c@x.test'));
  let elapsed = 100;
  const demoClock = runningClock(undefined, () => elapsed);
  assert.ok(demoClock() instanceof Date);
  const fixtureClock = runningClock('2026-12-15T03:42:00Z', () => elapsed);
  elapsed += 1725;
  assert.equal(fixtureClock().toISOString(), '2026-12-15T03:42:01.725Z');
  clock = new Date(clock.getTime() + 10 * 3600000 - 1);
  assert.equal((await fetch(url() + '/me', { headers: { cookie } })).status, 200);
  clock = new Date(clock.getTime() + 1);
  assert.equal((await fetch(url() + '/me', { headers: { cookie } })).status, 401);
});
