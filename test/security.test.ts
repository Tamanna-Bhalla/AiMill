import assert from 'node:assert/strict';
import { after,before,test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import pg from 'pg';
import { seedDemo,demo } from '../db/seed-demo.js';
import { createApp } from '../src/app.js';
import { caseStudyTime } from '../src/clock.js';
import { boundary,checkedRoutes } from '../src/route-access.js';
import { runtimePolicy } from '../src/runtime-policy.js';
import { assertTestDatabase } from './database.js';

const admin=new pg.Pool({connectionString:process.env.ADMIN_DATABASE_URL});
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
const origin='https://shop.example.test',password='production-mode-test-password';
const production={NODE_ENV:'production',APP_ORIGIN:origin};
let clock=caseStudyTime();
let delivered=0;
const app=createApp(pool,{now:()=>clock,runtime:runtimePolicy(production),paymentSecret:randomUUID(),
  deliverLimitCode:()=>{delivered++;},deliverMerchantCode:()=>{delivered++;},verifyMerchantSettlementToken:()=>true});
const server=app.listen(0,'127.0.0.1');
const api=()=> 'http://127.0.0.1:'+(server.address() as {port:number}).port+'/api/v1';
const post=(path:string,data:unknown,headers:Record<string,string>={})=>fetch(api()+path,{
  method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(data),
});
before(async()=>{
  if (!server.listening) await once(server,'listening');
  await assertTestDatabase(admin,pool);
  await admin.query('TRUNCATE organization,login_attempt,public_auth_rate CASCADE');
  await seedDemo(admin,password,'different-buying-test-password',randomUUID());
});
after(async()=>{await new Promise<void>(resolve=>server.close(()=>resolve()));await Promise.all([admin.end(),pool.end()]);});

test('deny-by-default route registration and declared public or external credential exceptions',()=>{
  const routes=checkedRoutes(express());
  assert.throws(()=>routes.get('/missing',(_req,res)=>res.end()),/no access declaration/);
  routes.get('/explicit',boundary('public'),(_req,res)=>res.end());
  assert.equal(routes.manifest[0].access,'public');
  const credentials=(app.locals.routeAccess as typeof routes.manifest).filter(route=>typeof route.access==='string');
  assert.deepEqual(credentials.map(route=>[route.method,route.path,route.access]).sort(),[
    ['GET','/healthz','public'],
    ['PATCH','/api/v1/merchant/offers/stock','signed-stock'],
    ['POST','/agent/v1/tools/:tool','agent-token'],
    ['POST','/api/v1/auth/login','public'],
    ['POST','/api/v1/auth/merchant-register','public'],
    ['POST','/api/v1/integrations/payment-events','signed-payment'],
    ['POST','/api/v1/integrations/refund-events','signed-refund'],
  ].sort());
});

test('every tenant relation uses RLS and shop_app cannot bypass it',async()=>{
  const {rows}=await admin.query<{name:string;rls:boolean}>(`SELECT c.relname AS name,c.relrowsecurity AS rls
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND EXISTS(
      SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attname='organization_id' AND NOT a.attisdropped)
    ORDER BY c.relname`);
  assert.ok(rows.length>35);
  assert.deepEqual(rows.filter(relation=>!relation.rls),[]);
  assert.equal((await admin.query("SELECT relrowsecurity FROM pg_class WHERE oid='organization'::regclass")).rows[0].relrowsecurity,true);
  assert.equal((await pool.query('SELECT rolbypassrls OR rolsuper AS bypass FROM pg_roles WHERE rolname=current_user')).rows[0].bypass,false);
  await assert.rejects(pool.query('SELECT * FROM public_auth_rate'),/permission denied/);
});

test('production rejects demo switches and enforces same-origin requests and secure cookies',async()=>{
  for (const config of [{...production,APP_ORIGIN:'http://shop.example.test'},
    {...production,APP_ORIGIN:undefined},{...production,DEMO_CLOCK_START:clock.toISOString()},
    {...production,DEMO_LIMIT_CODES:'1'},{...production,DEMO_MERCHANT_CODES:'1'}]) {
    assert.throws(()=>runtimePolicy(config));
  }
  const login={email:demo.merchantEmail,password};
  for (const rejected of ['https://other.example.test',origin+'.other.example.test','null']) {
    const response=await post('/auth/login',login,{origin:rejected});
    assert.equal(response.status,403);
    assert.equal((await response.json()).error.code,'ORIGIN_NOT_ALLOWED');
    assert.equal(response.headers.get('access-control-allow-origin'),null);
  }
  const merchant=await post('/auth/login',login,{origin});
  assert.equal(merchant.status,200,await merchant.clone().text());
  const setCookie=merchant.headers.get('set-cookie')!;
  assert.match(setCookie,/; Secure/);
  assert.match(setCookie,/; HttpOnly/);
  assert.match(setCookie,/; SameSite=Strict/);
  const headers={cookie:setCookie.split(';')[0],'x-csrf-token':(await merchant.json()).csrf_token,origin};
  assert.equal((await post('/merchant/profile/code',{channel:'email'},headers)).status,503);
  assert.equal((await post('/merchant/settlement/code',{token:'demo_settlement_fixture'},headers)).status,503);
  const buyer=await post('/auth/login',{email:demo.buyerEmail,password:'different-buying-test-password'},{origin});
  assert.equal(buyer.status,200);
  const buyerHeaders={cookie:buyer.headers.get('set-cookie')!.split(';')[0],'x-csrf-token':(await buyer.json()).csrf_token,origin};
  assert.equal((await post('/agent-profiles/'+demo.agentId+'/limit-code',{version:1,order_limit_paise:450000,month_limit_paise:1000000},buyerHeaders)).status,503);
  assert.equal((await post('/payments/'+randomUUID()+'/simulate',{},buyerHeaders)).status,503);
  assert.equal(delivered,0);
});

test('production auth rate limit spans identities, rejects forwarded-IP spoofing and resets at the boundary',async()=>{
  await admin.query('TRUNCATE public_auth_rate');
  for (let i=0;i<30;i++) {
    const response=await post('/auth/login',{}, {'x-forwarded-for':'192.0.2.'+(i+1)});
    assert.equal(response.status,400);
    await response.json();
  }
  const refused=await post('/auth/merchant-register',{}, {'x-forwarded-for':'192.0.2.100'});
  assert.equal(refused.status,429);
  assert.equal(refused.headers.get('retry-after'),'60');
  clock=new Date(clock.getTime()+60_000);
  assert.equal((await post('/auth/login',{})).status,400);
});
