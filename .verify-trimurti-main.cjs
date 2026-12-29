
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_ENTRY);
const { spawn, execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const pg = require('pg');
const db = 'shopsherpa_browser_test';
for (const name of ['ADMIN_DATABASE_URL','DATABASE_URL']) {
  const url = new URL(process.env[name]); url.pathname = '/' + db; process.env[name] = String(url);
}
const site = 'http://127.0.0.1:5173', password = randomUUID();
let browser, admin, pool, server, web;
async function ready(url) {
  for (let attempt=0;attempt<60;attempt++) {
    try { if ((await fetch(url)).status<500) return; } catch {}
    await new Promise(resolve=>setTimeout(resolve,250));
  }
  throw Error('Server failed to start');
}
(async () => {
  const { createApp } = await import('./src/app.ts');
  const { caseStudyTime } = await import('./src/clock.ts');
  const { seedSourcing,trimurti } = await import('./db/seed-sourcing.ts');
  const { trimurtiTerms } = await import('./db/trimurti-quotes.ts');
  execFileSync(process.execPath,['--import','tsx','db/migrate.ts'],{stdio:'inherit'});
  admin = new pg.Pool({connectionString:process.env.ADMIN_DATABASE_URL});
  pool = new pg.Pool({connectionString:process.env.DATABASE_URL});
  assert.equal((await admin.query('SELECT current_database() AS name')).rows[0].name,db);
  let clock = caseStudyTime();
  server = createApp(pool,{now:()=>clock}).listen(3000,'127.0.0.1');
  web = spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5173','--strictPort'],
    {stdio:['ignore','ignore','inherit'],windowsHide:true});
  await Promise.all([ready(site),ready('http://127.0.0.1:3000/api/v1/me')]);
  browser = await chromium.launch({executablePath:'C:/Program Files/BraveSoftware/Brave-Browser/Application/brave.exe',headless:true});
  for (const width of [390,768,1440]) {
    clock = caseStudyTime();
    await admin.query('TRUNCATE organization,login_attempt,audit_event CASCADE');
    await seedSourcing(admin,password);
    await admin.query('TRUNCATE rfq CASCADE');
    const pages=[];
    const login = async email => {
      const page = await browser.newPage({viewport:{width,height:900},timezoneId:'Asia/Kolkata'});
      pages.push(page);
      page.setDefaultTimeout(12000);
      await page.goto(site);
      await page.getByLabel('Email').fill(email);
      await page.getByLabel('Password').fill(password);
      await page.getByRole('button',{name:'Sign in',exact:true}).click();
      await page.getByRole('button',{name:'Sign out'}).waitFor();
      return page;
    };
    const size = async page => assert.equal(await page.locator('body').evaluate(body=>body.scrollWidth),width);
    const click = (page,name) => page.getByRole('button',{name,exact:true}).click();
    const link = (page,name) => page.getByRole('link',{name,exact:true}).click();
    const fill = (page,name,value) => page.getByLabel(name,{exact:true}).fill(String(value));
    const see = (page,text) => page.getByText(text,{exact:true}).waitFor();
    const draft = await login(trimurti.requesterEmail);
    await draft.getByText('New RFQ',{exact:true}).click();
    for (const [name,value] of [
      ['Title','500 LED battens'],['Item identifier','led-batten-20w-4ft'],['Quantity',500],
      ['Answer by (local time)','2026-12-17T17:00'],['Required by (local time)','2026-12-27T17:00'],
      ['Specifications (name: value, one per line)','Type: LED batten\nPower: 20 W\nLength: 4 feet'],
      ['Deliveries (place: quantity, one per line)','Warehouse 1: 200\nWarehouse 2: 200\nWarehouse 3: 100'],
    ]) await fill(draft,name,value);
    await click(draft,'Save draft');
    for (const supplier of trimurti.suppliers) await draft.getByLabel(supplier.name,{exact:true}).check();
    await click(draft,'Send RFQ');
    await draft.getByRole('link',{name:'Open comparison'}).waitFor();
    clock = new Date('2026-12-17T16:45:00+05:30');
    const buyer = await login(trimurti.requesterEmail);
    await link(buyer,'Open comparison');
    await buyer.getByText(/Quotations are sealed until/).waitFor();
    const suppliers=[];
    for (let i=0;i<3;i++) {
      const page = await login(trimurti.suppliers[i].email);
      suppliers.push(page);
      const terms = trimurtiTerms[i];
      await page.getByText('Submit quotation',{exact:true}).click();
      for (const [name,value] of [
        ['Minimum quantity',terms.minimum_quantity],['Freight (Rs)',terms.freight_paise/100],
        ['Delivery days',terms.delivery_days],['Valid until (local time)','2026-12-30T17:00'],
        ['Price steps (minimum pieces: Rs per pack, one per line)',terms.steps.map(s=>s.minimum_quantity+': '+s.pack_price_paise/100).join('\n')],
      ]) await fill(page,name,value);
      await page.getByLabel('Meets all specifications').check();
      await click(page,'Submit sealed quote');
      await see(page,'Version 1 submitted.');
      await size(page);
    }
    clock = new Date(trimurti.answerBy);
    await buyer.reload();
    for (const text of ['96.5','83.6','92.4','14 days, required 12','S3 costs Rs 5,500 less than S1 and arrives 2 days later']) await see(buyer,text);
    await size(buyer);
    await buyer.getByLabel('Valid only').check();
    assert.equal(await buyer.getByRole('columnheader').filter({hasText:'Ujjwal Electricals'}).count(),0);
    await buyer.getByLabel('Valid only').uncheck();
    await click(buyer,'Choose Nova Lumen');
    await fill(buyer,'Reason','9 days is enough. Saves Rs 5,500.');
    await click(buyer,'Save recommendation');
    await see(buyer,'Sent for company approval.');
    await link(buyer,'Purchase orders');
    await see(buyer,'No purchase orders yet.');
    const shalini = await login(trimurti.approverEmail);
    await link(shalini,'Approvals');
    await see(shalini,'3 timely quotations');
    await size(shalini);
    await click(shalini,'Approve');
    await see(shalini,'PO-2026-0093 sent to Nova Lumen.');
    await link(suppliers[2],'Purchase orders');
    await suppliers[2].getByRole('heading',{name:'PO-2026-0093',exact:true}).waitFor();
    await buyer.reload();
    await link(buyer,'PO-2026-0093');
    await fill(buyer,'Accepted pieces',296); await fill(buyer,'Rejected pieces',4); await fill(buyer,'Rejection reason','Broken in transit');
    await click(buyer,'Record receipt');
    await see(buyer,'296 accepted · 4 rejected · Broken in transit');
    clock = new Date('2026-12-17T17:03:00+05:30');
    await fill(buyer,'Accepted pieces',200);
    await click(buyer,'Record receipt');
    await see(buyer,'200 accepted · 0 rejected');
    await fill(buyer,'Invoiced pieces',500);
    await click(buyer,'Record invoice');
    await see(buyer,/^4 pieces · ₹820(?:\.00)?$/);
    await see(buyer,/^₹1,05,680(?:\.00)?$/);
    await size(buyer);
    for (const page of pages) await page.context().close();
    console.log('Main Trimurti browser '+width+' px: sealed, scores 96.5/83.6/92.4, PO-2026-0093, 496 accepted and Rs 820 difference');
  }
})().catch(error=>{console.error(error);process.exitCode=1;}).finally(async()=>{
  if(browser) await browser.close();
  if(web) web.kill();
  if(server) await new Promise(resolve=>server.close(resolve));
  if(admin) await admin.end();
  if(pool) await pool.end();
});
