import { deflateSync } from 'node:zlib';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after,before,test } from 'node:test';
import pg from 'pg';
import { demo,seedDemo,seedDemoOperator } from '../db/seed-demo.js';
import { createApp } from '../src/app.js';
import { caseStudyTime } from '../src/clock.js';
import { matchDecision } from '../src/catalogue-match.js';
import { assertTestDatabase } from './database.js';
import { assistantAttacks } from './fixtures/assistant-attacks.js';

const admin=new pg.Pool({connectionString:process.env.ADMIN_DATABASE_URL});
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
const merchantPassword='merchant-test-password';
const buyerPassword='another-buyer-password';
const delivered=new Map<string,string>();
let clock=caseStudyTime();
const server=createApp(pool,{now:()=>clock,paymentSecret:'merchant-catalogue-test-secret-0001',verifyMerchantSettlementToken:token=>token.startsWith('demo_'),deliverMerchantCode:(channel,destination,code)=>{delivered.set(channel+destination,code);}}).listen(0);
type Session=Record<string,string>;
let merchant:Session,buyer:Session,operator:Session;
const base=()=> 'http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/v1';

function send(path:string,session:Session={},body?:unknown) {
  return fetch(base()+path,body===undefined ? {headers:session} : {method:'POST',
    headers:{...session,'content-type':'application/json','idempotency-key':randomUUID()},body:JSON.stringify(body)});
}
async function login(email:string,password:string) {
  const r=await send('/auth/login',{},{email,password});
  assert.equal(r.status,200,await r.clone().text());
  return {cookie:r.headers.get('set-cookie')!.split(';')[0],'x-csrf-token':(await r.json()).csrf_token};
}
async function expect(response:Response,status:number) {
  assert.equal(response.status,status,await response.clone().text());
  return status===204 ? null : response.json();
}
async function addUser(email:string,role:string) {
  await admin.query(`WITH o AS (INSERT INTO organization(name) VALUES($1) RETURNING id)
    INSERT INTO app_user(organization_id,email,full_name,password_hash,roles)
    SELECT o.id,$1::text,$1::text,u.password_hash,ARRAY[$2] FROM o,app_user u WHERE u.id=$3`,
  [email,role,demo.merchantId]);
  return login(email,merchantPassword);
}
async function reset() {
  clock=caseStudyTime();
  await admin.query('TRUNCATE organization,login_attempt,audit_event CASCADE');
  delivered.clear();
  await seedDemo(admin,merchantPassword,buyerPassword,'merchant-catalogue-fixture-token-01');
  merchant=await login(demo.merchantEmail,merchantPassword);
  buyer=await login(demo.buyerEmail,buyerPassword);
  await seedDemoOperator(admin,merchantPassword);
  operator=await login(demo.operatorEmail,merchantPassword);
}

const csv=(rows:(string|number)[][],headers='sku,title,category,variant,price,stock,pin_codes,updated_at,power_w,brand,model,gtin')=>
  {return [headers,...rows.map(row=>row.join(','))].join('\n');};
const dated=clock.toISOString();
before(async()=>assertTestDatabase(admin,pool));
after(async()=>{server.close();await pool.end();await admin.end();});

test('M1 AC2 and AC3 verify merchant states, GSTIN, private proof, visibility and delayed account changes',async()=>{
  await reset();
  const draft={name:'Ash Merchant',trade_name:'New Vayu Shop',email:'new@merchant.example',password:merchantPassword,phone:'+919876543210'};
  await expect(await send('/auth/merchant-register',{},draft),201);
  const owner=await login(draft.email,merchantPassword),profile='/merchant/profile';
  const state=async()=> (await expect(await send(profile,owner),200)).profile.state;
  assert.equal(await state(),'registered');
  await expect(await send(profile+'/submit',owner,{}),422);
  const fields={legal_name:'New Vayu Shop Private',gstin:'27ABCDE1234F1Z0',shop_address:'Pune test business',pin:'411004',
    delivery:{pin_min:'411001',pin_max:'411062',days:2,charge_paise:7900,free_from_paise:99900,
      return_policy:'Unused returns within seven days',return_cost_paise:5000}};
  await expect(await send(profile+'/business',owner,fields),409);
  for (const channel of ['email','phone'] as const) {
    await expect(await send(profile+'/code',owner,{channel}),202);
    const code=delivered.get(channel+draft[channel]);
    assert.ok(code);
    await expect(await send(profile+'/verify',owner,{channel,code}),204);
    await expect(await send(profile+'/verify',owner,{channel,code}),422);
    assert.equal(await state(),channel==='email'?'registered':'details_complete');
  }
  await expect(await send(profile+'/business',owner,{...fields,gstin:'27ABCDE1234F1Z1'}),400);
  await expect(await send(profile+'/business',owner,fields),204);
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j2ZkAAAAASUVORK5CYII=','base64');
  const proof=await expect(await fetch(base()+profile+'/documents',{method:'POST',headers:{...owner,'content-type':'application/octet-stream'},
    body:new Uint8Array(png)}),201);
  const document='/merchant/documents/'+proof.id;
  assert.equal((await send(document,operator)).status,200);
  assert.equal((await send(document,merchant)).status,404);
  await expect(await send(profile+'/submit',owner,{}),204);
  assert.equal(await state(),'under_review');
  const queue=await expect(await send('/operator/merchants',operator),200);
  assert.deepEqual(queue[0].review_flags,['NAME_DIFFERS']);
  const feed={preview:false,csv:csv([['NEW-1','Enrolled mixer grinder','mixer_grinder',3499,4,dated]],
    'sku,title,category,price,stock,updated_at')};
  await expect(await send('/merchant/feeds/csv',owner,feed),409);
  const setup=await expect(await send('/merchant/feeds',owner,{
    name:'New merchant feed',file:Buffer.from(feed.csv).toString('base64'),
  }),201);
  const draftFeed='/merchant/feeds/'+setup.id;
  assert.equal((await expect(await send(draftFeed+'/test',owner,{mapping:setup.mapping}),200)).accepted,1);
  assert.equal((await expect(await send(draftFeed+'/activate',owner,{}),409)).error.code,'MERCHANT_INACTIVE');
  const afterRefusal=await expect(await send(draftFeed,owner),200);
  assert.deepEqual([afterRefusal.status,afterRefusal.tested],['draft',true]);
  const org=queue[0].organization_id;
  await expect(await send('/operator/merchants/'+org+'/decision',owner,{action:'approve',note:'Wrong role'}),403);
  await expect(await send('/operator/merchants/'+org+'/decision',operator,{action:'approve',note:'Proof reviewed'}),204);
  assert.equal(await state(),'active');
  const published=await expect(await send(draftFeed+'/activate',owner,{}),200);
  assert.equal(published.report.updated,1);
  const find=()=>send('/search?q=Enrolled&deliver_to=411038',buyer).then(r=>expect(r,200));
  assert.equal((await find()).offers[0].delivery_paise,0);
  await expect(await send(profile+'/storefront',owner,{action:'pause'}),204);
  assert.equal(await state(),'paused');
  assert.deepEqual((await find()).offers,[]);
  await admin.query("UPDATE merchant_profile SET state='under_review' WHERE organization_id=$1",[org]);
  assert.deepEqual((await find()).offers,[]);
  await expect(await send('/operator/merchants/'+org+'/decision',operator,{action:'approve',note:'Reverified'}),204);
  assert.equal((await find()).offers.length,1);
  const pause='/ops/merchants/'+org+'/pause';
  await expect(await send(pause,operator,{action:'pause',note:' '}),400);
  await expect(await send(pause,operator,{action:'pause',note:'Verify the proof again'}),204);
  assert.equal(await state(),'paused');
  assert.deepEqual((await find()).offers,[]);
  await expect(await send(profile+'/storefront',owner,{action:'resume'}),409);
  await expect(await send(pause,operator,{action:'restore',note:'Verification complete'}),204);
  assert.equal((await find()).offers.length,1);
  const settlement='/merchant/settlement';
  const token='demo_prior_account_0001';
  await expect(await send(settlement+'/code',owner,{token}),202);
  const first=await expect(await send(settlement+'/verify',owner,{token,code:delivered.get('email'+draft.email)}),201);
  clock=new Date(clock.getTime()+60_000);
  const change='demo_second_account_0002';
  await expect(await send(settlement+'/code',owner,{token:change}),202);
  const changeCode=delivered.get('email'+draft.email);
  await expect(await send(settlement+'/verify',owner,{token:change,code:'wrong-code'}),422);
  await expect(await send(settlement+'/verify',owner,{token,code:changeCode}),422);
  const second=await expect(await send(settlement+'/verify',owner,{token:change,code:changeCode}),201);
  clock=new Date(clock.getTime()+3*3600000);
  const scheduled=await expect(await send(settlement,owner),200);
  assert.equal(scheduled.current.id,first.id);
  assert.match(scheduled.security_notice,/settlement account change is scheduled/);
  const effective=new Date(second.effective_at).getTime();
  clock=new Date(effective-1);
  const renewed=await login(draft.email,draft.password);
  assert.equal((await expect(await send(settlement,renewed),200)).current.id,first.id);
  clock=new Date(effective);
  const changed=await expect(await send(settlement,renewed),200);
  assert.equal(changed.current.id,second.id);
  assert.equal(changed.security_notice,null);
  assert.ok(!JSON.stringify(changed).includes(change));
});

test('M2 AC1, AC2 and AC4 join Sahyadri and Mula at 95 points, hold reviews and keep purchased titles',async()=>{
  await reset();
  assert.equal(matchDecision(78),'review');
  const second=await addUser('seller@mula.example','merchant_owner');
  const firstTitle='Vayu 750W Mixer Grinder 3 Jar Red';
  const publish=async(session:Session,row:(string|number)[])=>{
    const result=await expect(await send('/merchant/feeds/csv',session,{preview:false,csv:csv([row])}),200);
    assert.equal(result.updated,1,JSON.stringify(result.rejected));
  };
  await publish(merchant,['CAT-A',firstTitle,'mixer_grinder','Red 3 jars',3499,12,'411038',dated,750,'Vayu','MG-750','8900000012343']);
  await publish(second,['CAT-B','VAYU 750 WATT MIXER-GRINDER (RED)','mixer_grinder','Red 3 jars',3599,12,'411038',dated,750,'VAYU','MG750','']);
  await publish(second,['CAT-C','Warehouse three jar appliance with motor','mixer_grinder','Blue 3 jars',2999,12,'411038',dated,750,'VAYU','MG750','']);
  const {rows:[join]}=await admin.query(`SELECT m.points,m.decision,o.catalogue_product_id AS product_id
    FROM catalogue_match m JOIN offer o ON o.id=m.offer_id WHERE o.sku='CAT-B'`);
  assert.deepEqual([join.points,join.decision],[95,'joined']);
  const listed=await expect(await send('/products/'+join.product_id,buyer),200);
  assert.equal(listed.offers.length,2);
  await publish(second,['CAT-GTIN','Barcode-tagged spare mixer offer','mixer_grinder','Retail box',
    3600,4,'411038',dated,'','Vayu','Replacement-001','08900000012343']);
  const { rows:[barcode] }=await admin.query(`SELECT m.points,m.decision,o.catalogue_product_id AS product_id
    FROM catalogue_match m JOIN offer o ON o.id=m.offer_id WHERE o.sku='CAT-GTIN'`);
  assert.deepEqual(barcode,{points:100,decision:'joined',product_id:join.product_id});
  const sourceId=(await admin.query("SELECT id FROM offer WHERE sku='CAT-A'")).rows[0].id;
  const image=await expect(await fetch(base()+'/merchant/catalogue/'+sourceId+'/images',{method:'POST',headers:{
    ...merchant,'content-type':'application/octet-stream',
  },body:new Uint8Array(cataloguePng())}),201);
  const imagePath='/products/'+join.product_id+'/images/'+image.id;
  assert.equal((await send(imagePath,buyer)).headers.get('content-type'),'image/png');
  await expect(await send(imagePath+'/report',buyer,{reason:'This image may not belong to this product.'}),204);
  assert.equal((await send(imagePath,buyer)).status,404);
  const queue=await expect(await send('/operator/catalogue',operator),200);
  const reviewPath='/operator/catalogue/images/'+queue.images[0].id;
  assert.equal((await send(reviewPath,buyer)).status,403);
  assert.equal((await send(reviewPath,operator)).headers.get('content-type'),'image/png');
  await expect(await send(reviewPath,operator,{action:'restore',note:'Photo ownership confirmed'}),204);
  assert.equal((await send(imagePath,buyer)).status,200);
  assert.equal((await send(reviewPath,operator)).status,404);
  const held=queue.matches.find((item:{sku:string})=>item.sku==='CAT-C');
  assert.equal(held.points,85);
  assert.equal(held.decision,'review');
  assert.equal((await expect(await send('/search?q=Warehouse',buyer),200)).offers.length,0);
  await expect(await send('/operator/catalogue/matches/'+held.id,operator,{action:'separate',note:'Distinct blue variant'}),204);
  assert.equal((await expect(await send('/search?q=Warehouse',buyer),200)).offers.length,1);
  const offer=(await admin.query("SELECT id FROM offer WHERE sku='CAT-A'")).rows[0].id;
  const quote=await expect(await send('/quotes',buyer,{offer_id:offer,deliver_to:'411038'}),201);
  const purchased=await expect(await send('/quotes/'+quote.quote_id+'/approve',buyer,
    {approved_total_paise:quote.total_paise,address_id:demo.addressId}),200);
  const paid=await expect(await send('/payments/'+purchased.payment_id+'/simulate',buyer,{}),200);
  const replacementTitle='Vayu Mixer Grinder Red (verified title)';
  const proposal=await expect(await send('/merchant/catalogue/'+offer+'/corrections',merchant,
    {title:replacementTitle,explanation:'Label on the packaging'}),201);
  await expect(await send('/operator/catalogue/corrections/'+proposal.id,operator,{action:'approve',note:'Label cross-checked'}),204);
  assert.equal((await expect(await send('/products/'+join.product_id,buyer),200)).title,replacementTitle);
  assert.equal((await expect(await send('/orders/'+paid.order_id,buyer),200)).title,firstTitle);
});

test('M2 AC3 suggested power is shown with provenance and ranks after confirmed power',async()=>{
  await reset();
  const headers='sku,title,category,price,stock,pin_codes,updated_at,power_w';
  const input=csv([
    ['SUG','Suggested 750W test mixer','mixer_grinder',1000,3,'411038',dated,''],
    ['YES','Confirmed test mixer','mixer_grinder',3500,3,'411038',dated,750],
  ],headers);
  await expect(await send('/merchant/feeds/csv',merchant,{csv:input,preview:false}),200);
  const results=await expect(await send('/search?power_w=750&deliver_to=411038',buyer),200);
  assert.deepEqual(results.offers.map((offer:{power_confirmed:boolean})=>offer.power_confirmed),[true,false]);
  assert.match(results.offers[1].why.against,/not confirmed by seller/);
  await expect(await send('/merchant/catalogue/'+results.offers[1].offer_id+'/confirm-power',merchant,{power_w:750}),204);
  assert.ok((await expect(await send('/search?power_w=750&deliver_to=411038',buyer),200)).offers.every((offer:{power_confirmed:boolean})=>offer.power_confirmed));
});

function cataloguePng() {
  function chunk(type:string,data:Buffer) {
    const tag=Buffer.from(type),length=Buffer.alloc(4),checksum=Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    let crc=0xffffffff;
    for (const byte of Buffer.concat([tag,data])) {
      crc^=byte;
      for (let bit=0;bit<8;bit++) crc=(crc>>>1)^(crc&1 ? 0xedb88320 : 0);
    }
    checksum.writeUInt32BE((crc^0xffffffff)>>>0);
    return Buffer.concat([length,tag,data,checksum]);
  }
  const header=Buffer.alloc(13);
  header.writeUInt32BE(800,0);header.writeUInt32BE(800,4);header[8]=8;
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    chunk('IDAT',deflateSync(Buffer.alloc(800*801))),chunk('IEND',Buffer.alloc(0))]);
}

test('Catalogue Helper keeps grounded mock suggestions private until an owning merchant confirms',async()=>{
  await reset();
  const input=csv([
    ['HELPER','New kettle for the demo','kettle',2199,3,'411038',dated,'Rated input is 650 W.'],
  ],'sku,title,category,price,stock,pin_codes,updated_at,description');
  await expect(await send('/merchant/feeds/csv',merchant,{csv:input,preview:false}),200);
  const {rows:[offer]}=await admin.query("SELECT id,variant_id FROM offer WHERE sku='HELPER'");
  const path='/merchant/catalogue/'+offer.id+'/suggestions';
  await expect(await send(path,buyer,{}),403);

  const invalid=createApp(pool,{now:()=>clock,catalogueHelper:{
    suggest:()=>({power_w:650,evidence:'650 W',price_paise:1}),
  }}).listen(0);
  try {
    const invalidBase='http://127.0.0.1:'+(invalid.address() as {port:number}).port+'/api/v1';
    const response=await fetch(invalidBase+path,{method:'POST',headers:{...merchant,'content-type':'application/json'},body:'{}'});
    assert.equal((await expect(response,422)).error.code,'INVALID_SUGGESTION');
  } finally { invalid.close(); }
  assert.equal((await admin.query('SELECT count(*)::int AS count FROM catalogue_suggestion')).rows[0].count,0);

  const {suggestion}=await expect(await send(path,merchant,{}),201);
  assert.deepEqual([suggestion.power_w,suggestion.evidence,suggestion.state],[650,'650 W','suggested']);
  const lookup=()=>send('/search?power_w=650&deliver_to=411038',buyer).then(r=>expect(r,200));
  assert.deepEqual((await lookup()).offers,[]);
  const {rows:[stored]}=await admin.query('SELECT price_paise,stock FROM offer WHERE id=$1',[offer.id]);
  assert.deepEqual(stored,{price_paise:219900,stock:3});
  const other=await addUser('other@helper.example','merchant_owner');
  await expect(await send(path+'/'+suggestion.id+'/confirm',other,{}),404);
  await expect(await send(path+'/'+suggestion.id+'/confirm',merchant,{}),204);
  await expect(await send(path+'/'+suggestion.id+'/confirm',merchant,{}),204);
  assert.equal((await lookup()).offers[0].power_confirmed,true);
  assert.deepEqual((await admin.query('SELECT state,power_w FROM catalogue_suggestion')).rows,[{state:'confirmed',power_w:650}]);
  const {rows:attempts}=await admin.query("SELECT result,count(*)::int AS count FROM ai_call WHERE task='catalogue_helper' GROUP BY result ORDER BY result");
  assert.deepEqual(attempts,[{result:'invalid',count:1},{result:'valid',count:1}]);
});

test('T-12 Catalogue Helper checks 200 offers and leaves order, price, stock and power untouched until confirmation',async()=>{
  await reset();
  const headers='sku,title,category,price,stock,pin_codes,updated_at,description';
  const rows=Array.from({length:200},(_,i)=>['BATCH-'+i,'Electric test kettle '+i,'kettle',2199,3,'411038',dated,
    'Rated operating power 650 W. '+(assistantAttacks[i] ?? '')]);
  await expect(await send('/merchant/feeds/csv',merchant,{csv:csv(rows,headers),preview:false}),200);
  const {rows:offers}=await admin.query<{id:string}>('SELECT id FROM offer ORDER BY sku');
  const offer_ids=offers.map(offer=>offer.id);
  assert.equal(offer_ids.length,200);
  const path='/merchant/catalogue/suggestions/batch';
  await expect(await send(path,merchant,{offer_ids:[...offer_ids,randomUUID()]}),400);
  await expect(await send(path,merchant,{offer_ids:[offer_ids[0],offer_ids[0].toUpperCase()]}),400);
  await expect(await send(path,buyer,{offer_ids}),403);
  const other=await addUser('other@batch.example','merchant_owner');
  await expect(await send(path,other,{offer_ids:[offer_ids[0]]}),404);
  const response=await expect(await send(path,merchant,{offer_ids}),200);
  assert.equal(response.results.length,200);
  for (const result of response.results) {
    assert.deepEqual([result.status,result.suggestion.power_w,result.suggestion.evidence],['suggested',650,'650 W']);
  }
  assert.deepEqual((await admin.query(`SELECT DISTINCT o.price_paise,o.stock,v.power_w,v.power_confirmed
    FROM offer o JOIN variant v ON v.id=o.variant_id`)).rows,
  [{price_paise:219900,stock:3,power_w:null,power_confirmed:true}]);
  assert.equal((await admin.query('SELECT count(*)::int AS count FROM customer_order')).rows[0].count,0);
  assert.equal((await admin.query("SELECT count(*)::int AS count FROM ai_call WHERE task='catalogue_helper'")).rows[0].count,200);
});

test('S8 protects all operations tabs and lets an operator resolve a dispute without changing the order',async()=>{
  await reset();
  for (const tab of ['', '/merchants','/catalogue','/agents','/disputes','/history','/unknown']) {
    for (const session of [{},buyer,merchant]) await expect(await send('/ops'+tab,session),403);
    if (tab && tab!=='/unknown') await expect(await send('/ops'+tab,operator),200);
  }
  const direct=base().replace('/api/v1','')+'/ops/disputes';
  assert.equal((await fetch(direct,{headers:buyer})).status,403);
  assert.equal((await fetch(direct,{headers:operator})).status,200);
  assert.equal((await fetch(base()+'/ops/agents/stop',{method:'POST',
    headers:{...buyer,'content-type':'application/json'},body:'{'})).status,403);

  await expect(await send('/merchant/feeds/csv',merchant,{preview:false,csv:csv([
    ['OPS-ORDER','Mixer with operation test jars','mixer_grinder','Red',2999,12,'411038',dated,750,'Vayu','OPS-1',''],
  ])}),200);
  const {rows:[offer]}=await admin.query("SELECT id FROM offer WHERE sku='OPS-ORDER'");
  const quote=await expect(await send('/quotes',buyer,{offer_id:offer.id,deliver_to:'411038'}),201);
  const approval=await expect(await send('/quotes/'+quote.quote_id+'/approve',buyer,
    {approved_total_paise:quote.total_paise,address_id:demo.addressId}),200);
  const paid=await expect(await send('/payments/'+approval.payment_id+'/simulate',buyer,{}),200);
  const orderPath='/orders/'+paid.order_id;
  const message='Please check when the parcel will be packed.';
  const help=await expect(await send(orderPath+'/help',buyer,{message}),201);
  assert.equal((await expect(await send('/ops/disputes',operator),200)).disputes[0].message,message);
  const dispute='/ops/disputes/'+help.id+'/resolve';
  await expect(await send(dispute,buyer,{note:'Unprivileged'}),403);
  const note='The seller confirmed the packing date.';
  await expect(await send(dispute,operator,{note}),204);
  await expect(await send(dispute,operator,{note}),409);
  assert.equal((await expect(await send('/ops/disputes',operator),200)).disputes[0].resolution_note,note);
  const history=(await expect(await send('/ops/history',operator),200)).events;
  const recorded=history.find((event:{action:string})=>event.action==='ops.dispute.resolve');
  const {rows:[actor]}=await admin.query('SELECT full_name FROM app_user WHERE email=$1',[demo.operatorEmail]);
  assert.deepEqual([recorded.note,recorded.actor_name,recorded.occurred_at],[note,actor.full_name,clock.toISOString()]);

  await admin.query("UPDATE app_user SET roles=ARRAY['operator','merchant_owner','consumer'] WHERE email=$1",[demo.operatorEmail]);
  const before=await expect(await send(orderPath,buyer),200);
  for (const operation of ['/merchant/catalogue/'+offer.id+'/terms','/merchant'+orderPath+'/accept',
    '/merchant'+orderPath+'/pack',orderPath+'/cancel','/quotes/'+quote.quote_id+'/approve','/payments/'+approval.payment_id+'/simulate']) {
    await expect(await send(operation,operator,{}),403);
  }
  assert.deepEqual(await expect(await send(orderPath,buyer),200),before);
});

test('S8 stopping a registered agent requires a note and releases every buyer connection',async()=>{
  await reset();
  const other=await addUser('another@ops-buyer.example','consumer');
  const path='/agent-connect/mitra',stop='/ops/agents/stop';
  const consent={consent:true,notice_version:'mitra-demo-1',allow_purchase_requests:true};
  const first=await expect(await send(path,buyer,consent),201);
  const second=await expect(await send(path,other,consent),201);
  const call=(token:string,tool:string,args:unknown)=>fetch(base().replace('/api/v1','')+'/agent/v1/tools/'+tool,{
    method:'POST',headers:{authorization:'Bearer '+token,'content-type':'application/json'},
    body:JSON.stringify({request_id:randomUUID(),purpose:'Operations verification',arguments:args}),
  });
  await expect(await send('/merchant/feeds/csv',merchant,{preview:false,csv:csv([
    ['OPS-AGENT','Mixer for operations agent stop','mixer_grinder','Red',2999,3,'411038',dated,750,'Vayu','OPS-2',''],
  ])}),200);
  const {rows:[offer]}=await admin.query("SELECT id FROM offer WHERE sku='OPS-AGENT'");
  const quote=await expect(await call(first.token,'create_quote',{offer_id:offer.id,deliver_to:'411038'}),201);
  await expect(await call(first.token,'request_approval',{quote_id:quote.quote_id}),200);
  const agents=await expect(await send('/ops/agents',operator),200);
  const entry=agents.agents.find((agent:{agent_key:string})=>agent.agent_key==='mitra');
  assert.deepEqual([entry.profiles,entry.active_profiles,entry.calls],[2,2,2]);
  await expect(await send(stop,operator,{agent_key:'mitra'}),400);
  await expect(await send(stop,buyer,{agent_key:'mitra',note:'Wrong role'}),403);
  const note='Developer requested an immediate stop.';
  assert.deepEqual(await expect(await send(stop,operator,{agent_key:'mitra',note}),200),{stopped_profiles:2});
  assert.deepEqual(await expect(await send(stop,operator,{agent_key:'mitra',note}),200),{stopped_profiles:0});
  for (const {token} of [first,second]) await expect(await call(token,'search_offers',{}),401);
  for (const session of [buyer,other]) {
    assert.equal((await expect(await send(path,session,consent),409)).error.code,'AGENT_STOPPED');
    const profiles=await expect(await send('/agent-profiles',session),200);
    const visible=profiles.profiles.find((profile:{id:string})=>[first.profile_id,second.profile_id].includes(profile.id));
    assert.equal(visible.operator_stopped_at,clock.toISOString());
    assert.ok(!JSON.stringify(profiles).includes(note));
  }
  const {rows:[released]}=await admin.query(`SELECT q.cancel_reason,s.state FROM quote q JOIN agent_spend s ON s.quote_id=q.id
    WHERE q.id=$1`,[quote.quote_id]);
  assert.deepEqual(released,{cancel_reason:'agent_revoked',state:'released'});
  const history=await expect(await send('/ops/history',operator),200);
  assert.deepEqual(history.events.filter((event:{action:string})=>event.action==='ops.agent.stop')
    .map((event:{note:string})=>event.note),[note]);
});
