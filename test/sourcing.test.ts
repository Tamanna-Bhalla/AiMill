
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { caseStudyTime } from '../src/clock.js';
import { seedSourcing, trimurti } from '../db/seed-sourcing.js';
import { trimurtiTerms } from '../db/trimurti-quotes.js';
import { assertTestDatabase } from './database.js';

const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const password = 'sourcing-test-password';
let clock = caseStudyTime();
const server = createApp(pool, { now: () => clock }).listen(0);
const url = () => 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api/v1';
const base = '/rfqs/' + trimurti.rfq;
type SessionHeaders = { cookie: string; 'x-csrf-token': string };
const sessions = new Map<string, SessionHeaders>();

async function request(email: string, path: string, body?: unknown, method = 'POST') {
  let session = sessions.get(email);
  if (!session) {
    const login = await fetch(url() + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }) });
    assert.equal(login.status, 200);
    session = { cookie: login.headers.get('set-cookie')!.split(';')[0], 'x-csrf-token': (await login.json()).csrf_token };
    sessions.set(email, session);
  }
  return fetch(url() + path, { method: body === undefined ? 'GET' : method,
    headers: { 'content-type': 'application/json', ...session }, body: JSON.stringify(body) });
}

const [s1,s2,s3] = trimurti.suppliers.map(s => s.email);
const terms = { quantity: 500, units_per_pack: 1, minimum_quantity: 200, freight_paise: 600000,
  delivery_days: 7, valid_until: '2027-01-10T00:00:00Z', meets_specification: true,
  steps: [{ minimum_quantity: 200, pack_price_paise: 21200 }] };

before(async () => {
  await assertTestDatabase(admin, pool);
  await admin.query('TRUNCATE organization,login_attempt CASCADE');
  await seedSourcing(admin, password);
});
after(async () => { server.close(); await admin.end(); await pool.end(); });

test('RFQ validates quantities, unique attributes, weights and deadlines before sending', async () => {
  const form = { title: 'Warehouse lights', item_key: 'light', quantity: 2, deliveries: [{ destination: 'Warehouse', quantity: 2 }],
    attributes: ['Type','Power','Length'].map(name => ({ name, value: 'Value' })),
    weights: { price: 50, speed: 25, reliability: 25 },
    answer_by: trimurti.answerBy, required_by: trimurti.requiredBy };
  for (const bad of [{ quantity: 3 }, { attributes: form.attributes.slice(0,2) }, { attributes: Array(3).fill(form.attributes[0]) },
    { weights: { price: 1, speed: 2, reliability: 3 } }, { required_by: form.answer_by }, { answer_by: clock.toISOString() }]) {
    assert.equal((await request(trimurti.requesterEmail,'/rfqs',{ ...form,...bad })).status,400);
  }
  const created = await request(trimurti.requesterEmail,'/rfqs',form);
  assert.equal(created.status,201);
  const path = '/rfqs/' + (await created.json()).id + '/send';
  const [a,b,c] = trimurti.suppliers.map(s => s.org);
  assert.equal((await request(trimurti.requesterEmail,path,{ suppliers: [a,a] })).status,409);
  assert.equal((await request(trimurti.requesterEmail,path,{ suppliers: [a,b] })).status,204);
  const other = await request(s3,'/rfqs/inbox');
  assert.deepEqual((await other.json()).map((r: { id: string }) => r.id),[trimurti.rfq]);
  assert.equal((await request(s3,path.replace('/send','/quotes'),terms)).status,404);
  assert.notEqual(c,b);
});

test('T-15 prices stay sealed, revisions are private, and answers are anonymous', async () => {
  const operator = 'operator@trimurti.example';
  await admin.query(`INSERT INTO app_user(organization_id,email,full_name,password_hash,roles)
    SELECT organization_id,$2,'Operator',password_hash,ARRAY['operator'] FROM app_user WHERE id=$1`,
  [trimurti.requester,operator]);
  const submitted = await request(s1,base + '/quotes',terms);
  assert.equal(submitted.status,201);
  const version = await submitted.json();
  assert.equal(version.version,1);
  assert.equal(version.terms,undefined);
  const revised = await request(s1,base + '/quotes',terms);
  assert.equal(revised.status,201);
  assert.equal((await revised.json()).version,2);
  const pricePath = base + '/quotes/' + version.id;
  assert.equal((await request(s2,pricePath)).status,404);
  assert.equal((await request(s1,pricePath)).status,403);
  for (const actor of [trimurti.requesterEmail,trimurti.approverEmail]) {
    const comparison = await request(actor,base + '/comparison');
    assert.equal(comparison.status,403);
    const { error } = await comparison.json();
    assert.equal(error.code,'SEALED_UNTIL');
    assert.equal(error.answer_by,new Date(trimurti.answerBy).toISOString());
  }
  assert.equal((await request(operator,base + '/comparison')).status,403);
  await assert.rejects(pool.query('SELECT * FROM supplier_quote_price'),/permission denied/);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.org',$1,true),set_config('app.now',$2,true)",[trimurti.company,clock]);
    assert.equal((await client.query('SELECT * FROM sourcing_prices($1,false)',[trimurti.rfq])).rowCount,0);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
  const question = await request(s1,base + '/questions',{ message: 'Are delivery appointments required?' });
  assert.equal(question.status,201);
  assert.deepEqual(await (await request(s2,base + '/questions')).json(),[]);
  assert.equal((await request(trimurti.requesterEmail,base + '/questions/' + (await question.json()).id + '/answer',
    { message: 'Please book a slot.' })).status,204);
  const shared = await (await request(s2,base + '/questions')).json();
  assert.equal(shared[0].answer,'Please book a slot.');
  assert.equal(shared[0].organization_id,undefined);

  sessions.clear();
  clock = new Date(trimurti.answerBy);
  assert.equal((await request(s2,pricePath)).status,404);
  assert.deepEqual((await (await request(s1,pricePath)).json()).terms,terms);
  assert.equal((await request(trimurti.requesterEmail,base + '/comparison')).status,200);
  const late = await request(s1,base + '/quotes',terms);
  assert.equal(late.status,201);
  assert.equal((await late.json()).late,true);
  assert.equal((await request(trimurti.requesterEmail,base + '/weights',{ price: 60,speed: 20,reliability: 20 },'PATCH')).status,409);
});

test('comparison scores actual submitted quotations and requires a separate exception reason', async () => {
  await admin.query('TRUNCATE organization,login_attempt CASCADE');
  sessions.clear();
  clock = new Date('2026-12-17T16:45:00+05:30');
  await seedSourcing(admin,password);
  const first = await request(s1,base + '/quotes',trimurtiTerms[0]);
  assert.equal(first.status,201);
  sessions.clear();
  clock = new Date(trimurti.answerBy);
  const single = await (await request(trimurti.requesterEmail,base + '/comparison')).json();
  assert.equal(single.one_supplier,true);
  const body = { quote_id: (await first.json()).id, reason: 'Meets our delivery schedule.' };
  const refused = await request(trimurti.requesterEmail,base + '/award',body);
  assert.equal(refused.status,400);
  assert.equal((await refused.json()).error.code,'EXCEPTION_REASON_REQUIRED');

  sessions.clear();
  clock = new Date('2026-12-17T16:46:00+05:30');
  for (const [email,quote] of [[s2,trimurtiTerms[1]],[s3,trimurtiTerms[2]]] as const) {
    assert.equal((await request(email,base + '/quotes',quote)).status,201);
  }
  clock = new Date(trimurti.answerBy);
  const response = await request(trimurti.requesterEmail,base + '/comparison');
  assert.equal(response.status,200);
  const compared = await response.json();
  assert.deepEqual(compared.quotes.map((q: { points: number }) => q.points),[96.5,83.6,92.4]);
  assert.equal(compared.quotes[2].total_paise,12567000);
  assert.equal(compared.quotes[1].unmet[0],'14 days, required 12');
  assert.equal((await request(trimurti.requesterEmail,base + '/award',
    { ...body, quote_id: compared.quotes[1].id })).status,400);
  const awarded = await request(trimurti.requesterEmail,base + '/award',
    { ...body, quote_id: compared.quotes[2].id, reason: '9 days is enough. Saves Rs 5,500.' });
  assert.equal(awarded.status,201);
  assert.equal((await awarded.json()).total_paise,12567000);
});
