import { refundAmount } from '../src/order-refunds.js';
import { signRefund } from '../src/refunds.js';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after,before,test } from 'node:test';
import pg from 'pg';
import { demo,seedDemo } from '../db/seed-demo.js';
import { createApp } from '../src/app.js';
import { caseStudyTime } from '../src/clock.js';
import { expireOrders,markQuietShipments,refreshMerchantScores } from '../src/fulfilment.js';
import { assertTestDatabase } from './database.js';

const admin = new pg.Pool({connectionString:process.env.ADMIN_DATABASE_URL});
const pool = new pg.Pool({connectionString:process.env.DATABASE_URL});
const merchantPassword = 'merchant-demo-password';
const buyerPassword = 'different-buyer-password';
const token = 'fulfilment-test-agent-token-00001';
let clock = caseStudyTime();
const server = createApp(pool,{ now:() => clock,paymentSecret:'fulfilment-test-payment-secret-key' }).listen(0);
type Headers = Record<string,string>;
let merchant: Headers, buyer: Headers;

async function send(path: string,headers: Headers = {}, body?: unknown) {
  const url = 'http://127.0.0.1:' + (server.address() as {port:number}).port + '/api/v1' + path;
  return fetch(url,body===undefined ? {headers} : {method:'POST',headers:{...headers,'content-type':'application/json',
    'idempotency-key':randomUUID()},body:JSON.stringify(body)});
}
async function login(email: string,password: string) {
  const response = await send('/auth/login',{},{email,password});
  assert.equal(response.status,200,await response.clone().text());
  return { cookie:response.headers.get('set-cookie')!.split(';')[0],'x-csrf-token':(await response.json()).csrf_token };
}
async function fixtures() {
  await admin.query('TRUNCATE organization,login_attempt,audit_event CASCADE');
  clock = caseStudyTime();
  await seedDemo(admin,merchantPassword,buyerPassword,token);
  merchant = await login(demo.merchantEmail,merchantPassword);
  buyer = await login(demo.buyerEmail,buyerPassword);
  const csv = await readFile(new URL('./fixtures/sahyadri-stock.csv',import.meta.url),'utf8');
  const imported = await send('/merchant/feeds/csv',merchant,{csv,preview:false});
  assert.equal(imported.status,200,await imported.clone().text());
}
const stock = async () => (await admin.query("SELECT stock FROM offer WHERE sku='VAYU-750-R3'")).rows[0].stock;
async function order(quantity=1) {
  const offer = (await admin.query("SELECT id FROM offer WHERE sku='VAYU-750-R3'")).rows[0].id;
  const response = await send('/quotes',buyer,{offer_id:offer,quantity,deliver_to:'411038'});
  assert.equal(response.status,201,await response.clone().text());
  const quote = await response.json();
  const review = await send('/quotes/' + quote.quote_id + '/approve',buyer,{
    approved_total_paise:quote.total_paise,address_id:demo.addressId,
  });
  assert.equal(review.status,200,await review.clone().text());
  const payment = await send('/payments/' + (await review.json()).payment_id + '/simulate',buyer,{});
  assert.equal(payment.status,200,await payment.clone().text());
  const { order_id } = await payment.json();
  assert.ok(order_id);
  return order_id as string;
}

before(async () => assertTestDatabase(admin,pool));
after(async () => { server.close(); await pool.end(); await admin.end(); });
test('M1 AC4 expires exactly at four working hours, restores stock once and notifies the buyer',async () => {
  await fixtures();
  const id = await order();
  assert.equal(await stock(),11);
  const promise = await pool.query("SELECT order_acceptance_deadline('2026-12-18T17:00:00+05:30') AS deadline");
  assert.equal(promise.rows[0].deadline.toISOString(),'2026-12-21T06:30:00.000Z');
  const { accept_by } = await (await send('/orders/' + id,buyer)).json();
  clock = new Date(new Date(accept_by).getTime()-1);
  assert.equal(await expireOrders(pool,clock),0);
  clock = new Date(accept_by);
  assert.equal((await send('/merchant/orders/'+id+'/accept',merchant,{})).status,409);
  assert.equal(await expireOrders(pool,clock),1);
  assert.equal(await expireOrders(pool,clock),0);
  assert.equal(await stock(),12);
  const result = await (await send('/orders/' + id,buyer)).json();
  assert.equal(result.status,'cancelled');
  assert.match(result.buyer_notice,/merchant did not accept/);
});

test('merchant acceptance prevents expiration and requires an owning merchant session',async () => {
  await fixtures();
  const id = await order();
  const target = '/merchant/orders/' + id + '/accept';
  assert.equal((await send(target,buyer,{})).status,403);
  assert.equal((await send(target,merchant,{})).status,204);
  assert.equal((await send(target,merchant,{})).status,204);
  clock = new Date('2026-12-15T14:00:00+05:30');
  assert.equal(await expireOrders(pool,clock),0);
  assert.equal((await (await send('/orders/' + id,buyer)).json()).status,'accepted');
  assert.equal(await stock(),11);
});

async function sentOrder(quantity=1) {
  const id = await order(quantity);
  const target = '/merchant/orders/' + id;
  assert.equal((await send(target + '/accept',merchant,{})).status,204);
  assert.equal((await send(target + '/pack',merchant,{})).status,204);
  assert.equal((await send(target + '/ship',merchant,{})).status,400);
  assert.equal((await send(target + '/ship',merchant,{tracking_number:'MOCK-381'})).status,204);
  return id;
}

test('M10 AC4 stores out-of-order events without regressing tracking; quiet parcels raise one task',async () => {
  await fixtures();
  const id = await sentOrder();
  const event = '/merchant/orders/' + id + '/shipment-events';
  clock = new Date('2026-12-18T09:12:00+05:30');
  assert.equal(await markQuietShipments(pool,clock),1);
  assert.equal(await markQuietShipments(pool,clock),0);
  buyer = await login(demo.buyerEmail,buyerPassword);
  const quiet = await (await send('/orders/' + id,buyer)).json();
  assert.match(quiet.buyer_notice,/three days/);
  assert.equal((await send(event,merchant,{status:'DELIVERED',event_at:'2026-12-17T15:10:00+05:30'})).status,401);
  merchant = await login(demo.merchantEmail,merchantPassword);
  buyer = await login(demo.buyerEmail,buyerPassword);
  assert.equal((await send(event,merchant,{status:'DELIVERED',event_at:'2026-12-17T15:10:00+05:30'})).status,204);
  assert.equal((await send(event,merchant,{status:'IN_TRANSIT',event_at:'2026-12-17T14:00:00+05:30'})).status,204);
  const delivered = await (await send('/orders/' + id,buyer)).json();
  assert.equal(delivered.status,'delivered');
  assert.equal(delivered.shipment.state,'delivered');
  assert.equal(new Date(delivered.shipment.latest_event_at).toISOString(),'2026-12-17T09:40:00.000Z');
  assert.equal(delivered.buyer_notice,null);
  assert.equal((await admin.query('SELECT id FROM shipment_event')).rowCount,3);
});

test('M10 AC3 lets the buyer cancel before dispatch and offers a return after dispatch',async () => {
  await fixtures();
  const beforeShip = await order();
  assert.equal((await send('/orders/'+beforeShip+'/cancel',buyer,{})).status,204);
  assert.equal(await stock(),12);
  const afterShip = await sentOrder();
  const cancelled = await send('/orders/'+afterShip+'/cancel',buyer,{});
  assert.equal(cancelled.status,409);
  const problem = (await cancelled.json()).error;
  assert.equal(problem.code,'RETURN_INSTEAD');
  assert.equal(problem.return_path,'/orders/'+afterShip+'#return');
  assert.equal(await stock(),11);
  assert.equal((await send('/orders/'+afterShip+'/help',buyer,{message:'Where is my parcel?'})).status,201);
  const visible = await (await send('/merchant/orders/'+afterShip,merchant)).json();
  assert.equal(visible.help[0].message,'Where is my parcel?');
});

test('T-23 another merchant cannot read or mutate an order by ID',async () => {
  await fixtures();
  const id = await order();
  await admin.query(`WITH org AS (INSERT INTO organization(name) VALUES('Other merchant') RETURNING id)
    INSERT INTO app_user(organization_id,email,full_name,password_hash,roles)
    SELECT org.id,'other@fulfilment.example','Other merchant',u.password_hash,ARRAY['merchant_owner']
    FROM org,app_user u WHERE u.id=$1`,[demo.merchantId]);
  const other = await login('other@fulfilment.example',merchantPassword);
  const path = '/merchant/orders/'+id;
  assert.equal((await send(path,other)).status,404);
  assert.equal((await send(path+'/accept',other,{})).status,404);
  assert.equal((await send(path+'/ship',other,{tracking_number:'OTHER-1'})).status,404);
});

async function deliveredOrder(quantity=1) {
  const id=await sentOrder(quantity);
  clock=new Date('2026-12-15T12:10:00+05:30');
  assert.equal((await send('/merchant/orders/'+id+'/shipment-events',merchant,{
    status:'DELIVERED',event_at:clock.toISOString(),
  })).status,204);
  return id;
}
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ZkAAAAASUVORK5CYII=','base64');
function photo(orderId: string,payload: Buffer) {
  return fetch('http://127.0.0.1:'+(server.address() as { port: number }).port+'/api/v1/orders/'+orderId+'/returns/photo',{
    method:'POST',headers:{...buyer,'content-type':'image/jpeg','content-disposition':'attachment; filename="evidence.jpg"'},
    body:new Uint8Array(payload),
  });
}

test('a fake JPG is refused, damaged replacements go to the merchant, and late returns are refused',async () => {
  await fixtures();
  const id=await deliveredOrder();
  const base='/orders/'+id+'/returns';
  assert.equal((await photo(id,Buffer.from('This is just text.'))).status,422);
  const uploaded=await photo(id,png);
  assert.equal(uploaded.status,201,await uploaded.clone().text());
  const {id:photo_id}=await uploaded.json();
  const result=await send(base,buyer,{quantity:1,reason:'damaged',solution:'replace',photo_id});
  assert.equal(result.status,201,await result.clone().text());
  const item=await result.json();
  assert.equal(item.status,'review');
  const merchantPath='/merchant/returns/'+item.id+'/decision';
  assert.equal((await send(merchantPath,merchant,{action:'approve'})).status,204);
  assert.equal((await send(merchantPath,merchant,{action:'send_replacement',tracking_number:'JAR-551'})).status,204);
  assert.equal((await send(merchantPath,merchant,{action:'close'})).status,204);
  const { returns }=await (await send(base,buyer)).json();
  assert.equal(returns[0].status,'closed');
  assert.equal(returns[0].replacement_tracking,'JAR-551');
  assert.equal((await admin.query('SELECT id FROM order_refund')).rowCount,0);
  clock=new Date(clock.getTime()+7*86_400_000+1);
  buyer=await login(demo.buyerEmail,buyerPassword);
  const tooLate=await send(base,buyer,{quantity:1,reason:'changed_mind',solution:'refund',unopened:true});
  assert.equal(tooLate.status,409);
  assert.equal((await tooLate.json()).error.code,'RETURN_WINDOW');
});

test('T-20 and M10 AC1 refund the share paid, and distinguish seller fault from a changed mind',async () => {
  const basics={unit:50000,ordered:3,quantity:1,priorQuantity:0,discount:15000,delivery:10000,deliveryCredited:0,returnCost:3000};
  assert.equal(refundAmount({...basics,sellerFault:true}).amount,55000);
  assert.equal(refundAmount({...basics,sellerFault:false}).amount,42000);
  assert.equal(refundAmount({...basics,delivery:0,returnCost:0,sellerFault:false}).amount,45000);
  await fixtures();
  await admin.query("UPDATE offer SET price_paise=50000 WHERE sku='VAYU-750-R3'");
  const id=await deliveredOrder(3);
  // Older paid-order snapshots can include a discount in the captured total.
  await admin.query('UPDATE customer_order SET total_paise=135000 WHERE id=$1',[id]);
  const base='/orders/'+id+'/returns';
  const accepted=await send(base,buyer,{quantity:1,reason:'changed_mind',solution:'refund',unopened:true});
  assert.equal(accepted.status,201,await accepted.clone().text());
  const returned=await accepted.json();
  assert.equal(returned.status,'approved');
  const request=base+'/'+returned.id+'/refund';
  assert.equal((await send(request,{...buyer,authorization:'Bearer '+token},{})).status,403);
  const requested=await send(request,buyer,{});
  assert.equal(requested.status,201,await requested.clone().text());
  const refund=await requested.json();
  assert.deepEqual([refund.state,refund.amount_paise],['requested',45000]);
  assert.equal((await (await send(request,buyer,{})).json()).id,refund.id);
  const transition='/merchant/refunds/'+refund.id+'/action';
  assert.equal((await send(transition,merchant,{action:'send'})).status,409);
  assert.equal((await send(transition,merchant,{action:'approve'})).status,204);
  assert.equal((await send(transition,merchant,{action:'send'})).status,204);
  for (let i=0;i<2;i++) assert.equal((await partnerRefund(id,refund.id,45000)).status,200);
  const { rows }=await admin.query('SELECT state,amount_paise FROM order_refund WHERE order_id=$1',[id]);
  assert.deepEqual(rows,[{state:'completed',amount_paise:45000}]);
});

function partnerRefund(order_id: string,refund_id: string,amount_paise: number) {
  const event={order_id,refund_id,amount_paise,occurred_at:clock.toISOString(),status:'completed' as const};
  const signature=signRefund('fulfilment-test-payment-secret-key',event);
  return send('/integrations/refund-events',{'x-payment-signature':signature},event);
}

test('M10 AC2 reports the remaining Rs 599 and the database rejects excess allocation',async () => {
  await fixtures();
  const id=await deliveredOrder();
  await admin.query('UPDATE customer_order SET total_paise=359900 WHERE id=$1',[id]);
  assert.equal((await partnerRefund(id,randomUUID(),300000)).status,200);
  const excess=await partnerRefund(id,randomUUID(),100000);
  assert.equal(excess.status,422);
  const {error}=await excess.json();
  assert.equal(error.code,'REFUND_TOO_HIGH');
  assert.equal(error.possible_paise,59900);
  await assert.rejects(admin.query(`INSERT INTO order_refund (id,organization_id,order_id,amount_paise,requested_at)
    VALUES ($1,$2,$3,100000,$4)`,[randomUUID(),demo.buyerOrgId,id,clock]),/refund_paid_cap/);
});

test('M1 AC1 stores daily seller history and publishes score 86 for 2 cancellations and 4 late deliveries per 100',async () => {
  await fixtures();
  assert.equal(await refreshMerchantScores(pool,clock),1);
  assert.equal((await (await send('/merchant/reliability',merchant)).json()).current.score,null);
  const original=await order();
  await admin.query(`WITH copied AS (
      INSERT INTO quote (organization_id,buyer_id,offer_id,creation_key,quantity,pin,title,merchant,return_policy,arrival_date,
        unit_price_paise,delivery_paise,created_at,expires_at,delivery_rule_paise)
      SELECT q.organization_id,q.buyer_id,q.offer_id,'score-' || g.n,q.quantity,q.pin,q.title,q.merchant,q.return_policy,
        q.arrival_date,q.unit_price_paise,q.delivery_paise,q.created_at,q.expires_at,q.delivery_rule_paise
      FROM quote q JOIN customer_order o ON o.quote_id=q.id CROSS JOIN generate_series(1,99) g(n) WHERE o.id=$1
      RETURNING *
    ), imported AS (
      INSERT INTO customer_order(organization_id,seller_organization_id,quote_id,buyer_id,title,merchant,quantity,total_paise,
        arrival_date,created_at,status,cancel_reason)
      SELECT q.organization_id,$2,q.id,q.buyer_id,q.title,q.merchant,q.quantity,q.total_paise,q.arrival_date,q.created_at,
        CASE WHEN split_part(q.creation_key,'-',2)::int<=2 THEN 'cancelled' ELSE 'delivered' END,'acceptance_timeout'
      FROM copied q RETURNING *
    )
    INSERT INTO shipment(organization_id,order_id,carrier,tracking_number,sent_at,latest_event_at,state)
    SELECT o.organization_id,o.id,'Mock','M-'||o.id,o.created_at,
      o.arrival_date::timestamp AT TIME ZONE 'Asia/Kolkata' + CASE WHEN split_part(q.creation_key,'-',2)::int<=6
        THEN interval '1 day' ELSE interval '0' END,'delivered'
    FROM imported o JOIN copied q ON q.id=o.quote_id WHERE o.status='delivered'`,[original,demo.merchantOrgId]);
  await admin.query('UPDATE organization SET reliability_score=100 WHERE id=$1',[demo.merchantOrgId]);
  clock=new Date('2026-12-19T12:00:00+05:30');
  assert.equal(await refreshMerchantScores(pool,clock),1);
  assert.equal(await refreshMerchantScores(pool,clock),0);
  merchant=await login(demo.merchantEmail,merchantPassword);
  const scores=await (await send('/merchant/reliability',merchant)).json();
  assert.deepEqual([scores.current.orders,scores.current.cancelled,scores.current.late,scores.current.score],[100,2,4,86]);
  assert.equal(scores.history.length,2);
  const {rows:[published]}=await pool.query('SELECT reliability_score FROM searchable_catalogue(NULL,$1) LIMIT 1',[caseStudyTime()]);
  assert.equal(published.reliability_score,86);
});

test('concurrent competing refunds respect the paid cap and a replay cannot spend it twice',async () => {
  await fixtures();
  const id = await deliveredOrder();
  await admin.query('UPDATE customer_order SET total_paise=359900 WHERE id=$1',[id]);
  const keys=[randomUUID(),randomUUID()];
  const replies=await Promise.all(keys.map(key=>partnerRefund(id,key,300000)));
  assert.deepEqual(replies.map(reply=>reply.status).sort(),[200,422]);
  const refused=await replies.find(reply=>reply.status===422)!.json();
  assert.deepEqual([refused.error.code,refused.error.possible_paise],['REFUND_TOO_HIGH',59900]);
  const accepted=keys[replies.findIndex(reply=>reply.ok)];
  const replays=await Promise.all([partnerRefund(id,accepted,300000),partnerRefund(id,accepted,300000)]);
  assert.ok(replays.every(reply=>reply.ok));
  const {rows:[result]}=await admin.query(`SELECT count(*)::int AS refunds,sum(amount_paise)::int AS amount
    FROM order_refund WHERE order_id=$1`,[id]);
  assert.deepEqual(result,{refunds:1,amount:300000});
});

test('merchant holidays start empty and apply only to future acceptance deadlines',async () => {
  await fixtures();
  assert.equal((await admin.query('SELECT * FROM merchant_holiday')).rowCount,0);
  const earlier=await order();
  await admin.query("INSERT INTO merchant_holiday VALUES($1,'2026-12-15','Fixture holiday')",[demo.merchantOrgId]);
  try {
    const later=await order();
    const {rows}=await admin.query('SELECT id,accept_by FROM customer_order WHERE id=ANY($1::uuid[])',[[earlier,later]]);
    const deadlines=new Map(rows.map(row=>[row.id,row.accept_by.toISOString()]));
    assert.equal(deadlines.get(earlier),'2026-12-15T07:42:00.000Z');
    assert.equal(deadlines.get(later),'2026-12-16T07:30:00.000Z');
    assert.equal((await pool.query('SELECT * FROM merchant_holiday')).rowCount,0);
  } finally {
    await admin.query('DELETE FROM merchant_holiday WHERE organization_id=$1',[demo.merchantOrgId]);
  }
});
