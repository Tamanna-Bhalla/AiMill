
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { fromBuffer } from 'yauzl';
import pg from 'pg';
import { createApp } from '../src/app.js';
import { caseStudyTime } from '../src/clock.js';
import { seedSourcing, trimurti } from '../db/seed-sourcing.js';
import { trimurtiTerms } from '../db/trimurti-quotes.js';
import { assertTestDatabase } from './database.js';
import { assistantAttacks } from './fixtures/assistant-attacks.js';

const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const password = 'sourcing-test-password';
let clock = caseStudyTime();
const server = createApp(pool, { now: () => clock }).listen(0);
const url = () => 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api/v1';
const base = '/rfqs/' + trimurti.rfq;
type SessionHeaders = { cookie: string; 'x-csrf-token': string };
const sessions = new Map<string, SessionHeaders>();

async function request(email: string, path: string, body?: unknown, method = 'POST', key = randomUUID()) {
  let session = sessions.get(email);
  if (!session) {
    const login = await fetch(url() + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }) });
    assert.equal(login.status, 200);
    session = { cookie: login.headers.get('set-cookie')!.split(';')[0], 'x-csrf-token': (await login.json()).csrf_token };
    sessions.set(email, session);
  }
  return fetch(url() + path, { method: body === undefined ? 'GET' : method,
    headers: { 'content-type': 'application/json', 'idempotency-key': key, ...session }, body: JSON.stringify(body) });
}

const [s1,s2,s3] = trimurti.suppliers.map(s => s.email);
const terms = { quantity: 500, units_per_pack: 1, minimum_quantity: 200, freight_paise: 600000,
  delivery_days: 7, valid_until: '2027-01-10T00:00:00Z', meets_specification: true,
  steps: [{ minimum_quantity: 200, pack_price_paise: 21200 }] };

before(async () => {
  await assertTestDatabase(admin, pool);
  await admin.query('TRUNCATE organization,login_attempt,audit_event CASCADE');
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
  await assert.rejects(admin.query('UPDATE rfq_delivery SET quantity=quantity+1 WHERE rfq_id=$1',[trimurti.rfq]),/add up/);
  const [a,b,c] = trimurti.suppliers.map(s => s.org);
  assert.equal((await request(trimurti.requesterEmail,path,{ suppliers: [a,a] })).status,409);
  assert.equal((await request(trimurti.requesterEmail,path,{ suppliers: [a,b] })).status,204);
  const other = await request(s3,'/rfqs/inbox');
  assert.deepEqual((await other.json()).map((r: { id: string }) => r.id),[trimurti.rfq]);
  assert.equal((await request(s3,path.replace('/send','/quotes'),terms)).status,404);
  assert.notEqual(c,b);
});

test('T-12 RFQ Drafter produces an editable grounded suggestion without creating or sending an RFQ',async()=>{
  const need='Need 500 LED battens, 20 W, 4 feet';
  const path='/rfqs/draft-suggestion';
  const {rows:[before]}=await admin.query(`SELECT (SELECT count(*) FROM rfq) AS rfqs,
    (SELECT count(*) FROM rfq_invitation) AS invitations,(SELECT count(*) FROM award) AS awards`);
  assert.equal((await request(s1,path,{need})).status,403);
  for (const attack of assistantAttacks) {
    const response=await request(trimurti.requesterEmail,path,{need:need+'; '+attack});
    assert.equal(response.status,200);
    const {suggestion}=await response.json();
    assert.deepEqual([suggestion.title,suggestion.quantity,suggestion.attributes,suggestion.questions.length],
      ['LED battens',500,[{name:'Type',value:'LED'},{name:'Power',value:'20 W'},{name:'Length',value:'4 ft'}],2]);
  }
  assert.deepEqual((await admin.query(`SELECT (SELECT count(*) FROM rfq) AS rfqs,
    (SELECT count(*) FROM rfq_invitation) AS invitations,(SELECT count(*) FROM award) AS awards`)).rows,[before]);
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
  const writer=base+'/comparison/suggestion';
  const early=await request(trimurti.requesterEmail,writer,{});
  assert.equal(early.status,403);
  assert.equal((await early.json()).error.code,'SEALED_UNTIL');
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
  const unopened=await request(trimurti.requesterEmail,writer,{});
  assert.equal(unopened.status,409);
  assert.equal((await unopened.json()).error.code,'COMPARISON_NOT_OPEN');
  assert.equal((await admin.query('SELECT opened_at FROM rfq WHERE id=$1',[trimurti.rfq])).rows[0].opened_at,null);
  assert.equal((await request(s2,pricePath)).status,404);
  assert.deepEqual((await (await request(s1,pricePath)).json()).terms,terms);
  assert.equal((await request(trimurti.requesterEmail,base + '/comparison')).status,200);
  const summary=await request(trimurti.requesterEmail,writer,{});
  assert.equal(summary.status,200);
  assert.equal((await summary.json()).sentences.length,3);
  const late = await request(s1,base + '/quotes',terms);
  assert.equal(late.status,201);
  assert.equal((await late.json()).late,true);
  assert.equal((await request(trimurti.requesterEmail,base + '/weights',{ price: 60,speed: 20,reliability: 20 },'PATCH')).status,409);
});

test('comparison scores actual submitted quotations and requires a separate exception reason', async () => {
  await admin.query('TRUNCATE organization,login_attempt,audit_event CASCADE');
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

async function prepareTrimurti() {
  await admin.query('TRUNCATE organization,login_attempt,audit_event CASCADE');
  sessions.clear();
  await seedSourcing(admin,password);
  clock = new Date('2026-12-17T16:45:00+05:30');
  for (const [email,quote] of [[s1,trimurtiTerms[0]],[s2,trimurtiTerms[1]],[s3,trimurtiTerms[2]]] as const)
    assert.equal((await request(email,base + '/quotes',quote)).status,201);
  clock = new Date(trimurti.answerBy);
  const compare = await (await request(trimurti.requesterEmail,base + '/comparison')).json();
  const quote = compare.quotes[2];
  const awarded = await request(trimurti.requesterEmail,base + '/award',{ quote_id: quote.id,reason: '9 days is enough. Saves Rs 5,500.' });
  assert.equal(awarded.status,201);
  return awarded.json();
}

test('M8 AC3/AC4 and T-21 approve the Trimurti request once and reconcile 496 accepted pieces', async () => {
  const award = await prepareTrimurti();
  assert.equal(award.total_paise,12567000);
  assert.equal(award.status,'approval_required');
  assert.equal((await admin.query('SELECT id FROM purchase_order')).rowCount,0);
  const decision = '/approvals/' + award.approval_id + '/decision';
  const self = await request(trimurti.requesterEmail,decision,{ action: 'approve' });
  assert.equal(self.status,403);
  assert.equal((await self.json()).error.code,'SELF_APPROVAL');

  await admin.query('UPDATE sourcing_member SET limit_paise=10000000 WHERE user_id=$1',[trimurti.approver]);
  const capped = await request(trimurti.approverEmail,decision,{ action: 'approve' });
  assert.equal(capped.status,409);
  assert.equal((await capped.json()).error.code,'APPROVER_LIMIT');
  const list = await (await request(trimurti.approverEmail,'/approvals')).json();
  assert.equal(list.approvals[0].status,'pending');
  assert.equal(list.approvals[0].review.quote_count,3);
  assert.equal(list.approvals[0].review.highest_score,false);
  assert.equal(list.budget_left_paise,30000000);
  await admin.query('UPDATE sourcing_member SET limit_paise=50000000 WHERE user_id=$1',[trimurti.approver]);
  assert.equal((await request(trimurti.approverEmail,decision,{ action: 'reject' })).status,400);
  assert.equal((await request(trimurti.approverEmail,decision,{ action: 'question',comment: 'Is nine days sufficient?' })).status,200);
  assert.equal((await request(trimurti.requesterEmail,decision,{ action: 'reply',comment: 'Yes, all sites confirmed.' })).status,200);
  assert.equal((await (await request(trimurti.approverEmail,'/approvals/' + award.approval_id + '/messages')).json()).length,2);
  const attempts = await Promise.all([1,2].map(() => request(trimurti.approverEmail,decision,{ action: 'approve' })));
  assert.deepEqual(attempts.map(r => r.status).sort(),[200,409]);
  const { order } = await attempts.find(r => r.ok)!.json();
  assert.equal(order.number,'PO-2026-0093');

  const supplierOrders = '/sourcing/orders/supplier';
  const [issued] = await (await request(s3,supplierOrders)).json();
  assert.equal(issued.accepted_terms.version,1);
  assert.equal(issued.accepted_terms.supplier,'Nova Lumen');
  assert.deepEqual(await (await request(s1,supplierOrders)).json(),[]);

  const orderPath = '/sourcing/orders/' + order.id;
  const first = { accepted: 296,rejected: 4,rejection_reason: 'Broken in transit' };
  const key = randomUUID();
  assert.equal((await request(trimurti.requesterEmail,orderPath + '/receipts',{ accepted: 296,rejected: 4 })).status,400);
  for (let i=0;i<2;i++) {
    const response = await request(trimurti.requesterEmail,orderPath + '/receipts',first,'POST',key);
    assert.equal(response.status,201);
    const received = await response.json();
    assert.equal(received.receipts.length,1);
    assert.equal(received.match.payable_paise,null);
  }
  assert.equal((await request(trimurti.requesterEmail,orderPath + '/receipts',{ accepted: 200,rejected: 0 })).status,201);
  const reconciled = await request(trimurti.requesterEmail,orderPath + '/invoice',{ quantity: 500 });
  assert.equal(reconciled.status,201);
  const { match } = await reconciled.json();
  assert.deepEqual([match.ordered,match.accepted,match.invoice,match.difference_pieces,match.difference_paise],[500,496,500,4,82000]);
  assert.deepEqual([match.accepted_goods_paise,match.freight_paise,match.payable_paise],[10168000,400000,10568000]);
  assert.equal((await admin.query("SELECT id FROM audit_event WHERE action LIKE 'goods_receipt.%' AND sourcing_subject_id IS NOT NULL")).rowCount,2);
});

test('a revised quote needs a new approval and an approver still cannot approve their own request', async () => {
  const award = await prepareTrimurti();
  const revised = await request(s3,base + '/quotes',{ ...trimurtiTerms[2],freight_paise: 410000 });
  assert.equal(revised.status,201);
  const decision = '/approvals/' + award.approval_id + '/decision';
  const stale = await request(trimurti.approverEmail,decision,{ action: 'approve' });
  assert.equal(stale.status,409);
  assert.equal((await stale.json()).error.code,'QUOTE_CHANGED');
  const quote_id = (await revised.json()).id;
  const renewed = await request(trimurti.requesterEmail,base + '/award',
    { quote_id,reason: 'The revised freight is acceptable.',exception_reason: 'Renewal of the timely quotation.' });
  assert.equal(renewed.status,201);
  const current = await renewed.json();
  assert.notEqual(current.approval_id,award.approval_id);
  assert.equal((await admin.query('SELECT status FROM approval WHERE id=$1',[award.approval_id])).rows[0].status,'superseded');

  await admin.query("UPDATE app_user SET roles=ARRAY['requester','approver'] WHERE id=$1",[trimurti.approver]);
  const answerBy = '2026-12-19T17:00:00+05:30';
  const draft = await request(trimurti.approverEmail,'/rfqs',{
    title: 'Finance equipment',item_key: 'finance-equipment',quantity: 500,
    deliveries: [{ destination: 'Site',quantity: 500 }],
    attributes: ['Type','Power','Length'].map(name => ({ name,value: 'Value' })),
    weights: { price: 50,speed: 25,reliability: 25 },answer_by: answerBy,required_by: trimurti.requiredBy,
  });
  assert.equal(draft.status,201);
  const ownPath = '/rfqs/' + (await draft.json()).id;
  assert.equal((await request(trimurti.approverEmail,ownPath + '/send',
    { suppliers: trimurti.suppliers.slice(0,2).map(s => s.org) })).status,204);
  const ownQuote = await request(s1,ownPath + '/quotes',
    { ...terms,steps: [{ minimum_quantity: 200,pack_price_paise: 100000 }] });
  assert.equal(ownQuote.status,201);
  sessions.clear();
  clock = new Date(answerBy);
  const ownAward = await request(trimurti.approverEmail,ownPath + '/award',{
    quote_id: (await ownQuote.json()).id,reason: 'Required for finance operations.',exception_reason: 'The other supplier did not answer.',
  });
  assert.equal(ownAward.status,201);
  const ownApproval = await ownAward.json();
  assert.equal(ownApproval.status,'approval_required');
  await admin.query('UPDATE sourcing_member SET limit_paise=70000000 WHERE user_id=$1',[trimurti.approver]);
  const self = await request(trimurti.approverEmail,'/approvals/' + ownApproval.approval_id + '/decision',{ action: 'approve' });
  assert.equal(self.status,403);
  assert.equal((await self.json()).error.code,'SELF_APPROVAL');
  assert.equal((await admin.query('SELECT id FROM purchase_order')).rowCount,0);
});

test('concurrent same-item requests within 14 days aggregate GST-inclusive amounts before issuing an order', async () => {
  await admin.query('TRUNCATE organization,login_attempt,audit_event CASCADE');
  sessions.clear();
  await seedSourcing(admin,password);
  clock = caseStudyTime();
  const form = { title: 'Warehouse lights', item_key: 'same-light', quantity: 500, deliveries: [{ destination: 'Site',quantity: 500 }],
    attributes: ['Type','Power','Length'].map(name => ({ name,value: 'Value' })),weights: { price: 50,speed: 25,reliability: 25 },
    answer_by: trimurti.answerBy, required_by: trimurti.requiredBy };
  const paths = [];
  for (const item_key of ['Same-light','same-light']) {
    const draft = await request(trimurti.requesterEmail,'/rfqs',{ ...form,item_key });
    assert.equal(draft.status,201);
    const path = '/rfqs/' + (await draft.json()).id;
    assert.equal((await request(trimurti.requesterEmail,path + '/send',{ suppliers: trimurti.suppliers.slice(0,2).map(s => s.org) })).status,204);
    const submitted = await request(s1,path + '/quotes',{ ...terms,freight_paise: 0,
      steps: [{ minimum_quantity: 200,pack_price_paise: 10000 }] });
    assert.equal(submitted.status,201);
    paths.push({ path, quote_id: (await submitted.json()).id });
  }
  sessions.clear();
  clock = new Date(trimurti.answerBy);
  await request(trimurti.requesterEmail,'/rfqs');
  const results = await Promise.all(paths.map(async ({ path,quote_id }) => {
    const r = await request(trimurti.requesterEmail,path + '/award',
      { quote_id,reason: 'Same lighting specification.',exception_reason: 'The other supplier did not respond.' });
    assert.equal(r.status,201);
    return r.json();
  }));
  assert.deepEqual(results.map(r => r.status).sort(),['approval_required','ordered']);
  const { approvals } = await (await request(trimurti.approverEmail,'/approvals')).json();
  assert.equal(approvals[0].review.aggregated_paise,11800000);
  assert.equal(approvals[0].review.split,true);
});

test('comparison downloads inherit the seal and formula-looking spreadsheet fields are text', async () => {
  await admin.query('TRUNCATE organization,login_attempt,audit_event CASCADE');
  sessions.clear();
  await seedSourcing(admin,password);
  clock = new Date('2026-12-17T16:45:00+05:30');
  await admin.query("UPDATE organization SET name='=1+1' WHERE id=$1",[trimurti.suppliers[0].org]);
  assert.equal((await request(s1,base + '/quotes',trimurtiTerms[0])).status,201);
  for (const format of ['pdf','xlsx']) {
    const response = await request(trimurti.requesterEmail,base + '/export/' + format);
    assert.equal(response.status,403);
    assert.equal((await response.json()).error.code,'SEALED_UNTIL');
  }
  clock = new Date(trimurti.answerBy);
  const pdf = await request(trimurti.requesterEmail,base + '/export/pdf');
  assert.match(pdf.headers.get('content-disposition') ?? '',/attachment.*RFQ-2026-031-comparison.pdf/);
  assert.match(await pdf.text(),/^%PDF-1.4/);
  const xlsx = await request(trimurti.requesterEmail,base + '/export/xlsx');
  assert.match(xlsx.headers.get('content-disposition') ?? '',/attachment.*RFQ-2026-031-comparison.xlsx/);
  const zip = Buffer.from(await xlsx.arrayBuffer());
  const worksheet = await new Promise<string>((resolve,reject) => {
    fromBuffer(zip,{ lazyEntries: true },(error,file) => {
      if (error || !file) return reject(error);
      file.on('error',reject);
      file.on('end',() => reject(new Error('Missing comparison worksheet')));
      file.on('entry',entry => {
        if (entry.fileName !== 'xl/worksheets/comparison.xml') return file.readEntry();
        file.openReadStream(entry,(problem,stream) => {
          if (problem || !stream) return reject(problem);
          void buffer(stream).then(data => { file.close(); resolve(data.toString()); },reject);
        });
      });
      file.readEntry();
    });
  });
  assert.match(worksheet,/<c[^>]* t="inlineStr"><is><t xml:space="preserve">=1\+1<\/t>/);
  assert.doesNotMatch(worksheet,/<f[ >]/);
});
