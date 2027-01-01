import { boundary,type Routes } from './route-access.js';

import { createHash,randomBytes } from 'node:crypto';
import argon2 from 'argon2';
import express from 'express';
import type { Pool,PoolClient } from 'pg';
import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import type { Clock } from './clock.js';
import type { Tenant } from './database.js';
import { fulfilmentInput,fulfilmentResult,type OrderAccess,type OrderActor } from './fulfilment.js';
import { photoType } from './return-media.js';

const title=z.string().trim().min(2).max(150);
const account=z.object({name:title,trade_name:title,email:z.email().max(254),password:z.string().min(12).max(200),
  phone:z.string().regex(/^\+[1-9]\d{7,14}$/)}).strict();
const modes=z.enum(['email','phone']);
const pin=z.string().regex(/^[1-9]\d{5}$/);
const money=z.number().int().min(0).max(1000000);
const delivery=z.object({pin_min:pin,pin_max:pin,days:z.number().int().min(0).max(30),charge_paise:money,
  free_from_paise:money.positive().nullable(),return_policy:z.string().trim().min(1).max(500),return_cost_paise:money})
  .strict().refine(x=>x.pin_min<=x.pin_max,'The first PIN must come before the last PIN.');
const alphabet='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function validGstin(value:string) {
  if (!/^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(value)) return false;
  const sum=[...value.slice(0,14)].reverse().reduce((total,letter,index)=>{
    const product=alphabet.indexOf(letter)*(index%2===0 ? 2 : 1);
    return total+Math.floor(product/36)+product%36;
  },0);
  return alphabet[(36-sum%36)%36]===value[14];
}
const business=z.object({legal_name:title,gstin:z.string().trim().toUpperCase().refine(validGstin,'Check the GSTIN and its check character.').nullable(),
  shop_address:z.string().trim().min(5).max(500),pin,delivery}).strict();
const digest=(value:string) => createHash('sha256').update(value).digest('hex');
export type MerchantCodeDelivery=(channel:'email'|'phone',destination:string,code:string)=>Promise<void>|void;
const profileFields='organization_id,owner_id,state,legal_name,trade_name,gstin,shop_address,pin,verified_email_at,verified_phone_at,email,phone,delivery,review_note,review_flags,operator_paused_at';

export async function setOperator(c:PoolClient,user:OrderActor) {
  await c.query("SELECT set_config('app.actor',$1,true)",[user.user_id]);
}

export function registerMerchantOnboarding(app:Routes,pool:Pool,tenant:Tenant,allow:OrderAccess,now:Clock,deliver?:MerchantCodeDelivery) {
  const owner=allow('merchant_owner'),operator=allow('operator');
  const base='/api/v1/merchant/profile';
  app.post('/api/v1/auth/merchant-register',boundary('public'),async (req,res)=>{
    const data=fulfilmentInput(account,req.body);
    if (!deliver) throw new CommerceError(503,'CODE_DELIVERY_UNAVAILABLE','Merchant registration is unavailable.');
    const email=data.email.toLowerCase();
    const {rows:[limit]}=await pool.query('SELECT take_login_attempt($1,$2,$3) AS allowed',[email,req.ip ?? req.socket.remoteAddress,now()]);
    if (!limit.allowed) throw new CommerceError(429,'RATE_LIMIT','Try again in 15 minutes.');
    const hash=await argon2.hash(data.password,{type:argon2.argon2id});
    try {
      await pool.query('SELECT register_merchant_account($1,$2,$3,$4,$5)',[data.name,data.trade_name,email,data.phone,hash]);
    } catch(error) {
      if (error && typeof error==='object' && 'code' in error && error.code==='23505') {
        throw new CommerceError(409,'ACCOUNT_EXISTS','Use your existing account or a different email.');
      }
      throw error;
    }
    res.status(201).json({state:'registered'});
  });
  app.get(base,owner,async (_req,res)=>{
    const user:OrderActor=res.locals.user;
    res.json(await tenant(user.organization_id,async c=>{
      const {rows:[profile]}=await c.query(`SELECT ${profileFields} FROM merchant_profile WHERE owner_id=$1`,[user.user_id]);
      const {rows:documents}=await c.query('SELECT id,content_type,created_at FROM merchant_document ORDER BY created_at DESC,id');
      return {profile:profile ?? null,documents};
    }));
  });
  app.post(base+'/code',owner,async (req,res)=>{
    const channel=fulfilmentInput(z.object({channel:modes}).strict(),req.body).channel;
    if (!deliver) throw new CommerceError(503,'CODE_DELIVERY_UNAVAILABLE','Verification delivery is unavailable.');
    const user:OrderActor=res.locals.user;
    const code=randomBytes(12).toString('base64url');
    const target=await tenant(user.organization_id,async c=>{
      const {rows:[profile]}=await c.query(`SELECT email,phone,verified_email_at,verified_phone_at
        FROM merchant_profile WHERE owner_id=$1 FOR UPDATE`,[user.user_id]);
      if (!profile) throw new CommerceError(404,'NOT_FOUND','Merchant profile not found.');
      if (profile[channel==='email' ? 'verified_email_at' : 'verified_phone_at']) {
        throw new CommerceError(409,'VERIFIED','This contact is already verified.');
      }
      const stamp=now();
      const result=await c.query(`INSERT INTO merchant_challenge(organization_id,purpose,code_hash,issued_at,expires_at)
        VALUES($1,$2,$3,$4,$4::timestamptz+interval '10 minutes') ON CONFLICT(organization_id,purpose)
        DO UPDATE SET code_hash=excluded.code_hash,issued_at=excluded.issued_at,expires_at=excluded.expires_at
        WHERE merchant_challenge.issued_at<=excluded.issued_at-interval '1 minute'`,[user.organization_id,channel,digest(code),stamp]);
      if (!result.rowCount) throw new CommerceError(429,'RATE_LIMIT','Wait one minute before requesting another code.');
      return profile[channel] as string;
    });
    await deliver(channel,target,code);
    res.status(202).json({sent:true});
  });
  app.post(base+'/verify',owner,async (req,res)=>{
    const {channel,code}=fulfilmentInput(z.object({channel:modes,code:z.string().min(1).max(100)}).strict(),req.body);
    const user:OrderActor=res.locals.user;
    await tenant(user.organization_id,async c=>{
      const stamp=now();
      await c.query('SELECT owner_id FROM merchant_profile WHERE owner_id=$1 FOR UPDATE',[user.user_id]);
      const taken=await c.query('DELETE FROM merchant_challenge WHERE purpose=$1 AND code_hash=$2 AND expires_at>$3',
        [channel,digest(code),stamp]);
      if (!taken.rowCount) throw new CommerceError(422,'CODE_INVALID','This code is invalid or expired.');
      const field=channel==='email' ? 'verified_email_at' : 'verified_phone_at';
      const other=channel==='email' ? 'verified_phone_at' : 'verified_email_at';
      await c.query(`UPDATE merchant_profile SET ${field}=$2,state=CASE WHEN state='registered' AND ${other} IS NOT NULL
        THEN 'details_complete' ELSE state END WHERE owner_id=$1`,[user.user_id,stamp]);
    });
    res.status(204).end();
  });
  app.post(base+'/business',owner,async (req,res)=>{
    const user:OrderActor=res.locals.user,form=fulfilmentInput(business,req.body);
    await tenant(user.organization_id,async c=>{
      const saved=await c.query(`UPDATE merchant_profile SET legal_name=$2,gstin=$3,shop_address=$4,pin=$5,delivery=$6
        WHERE owner_id=$1 AND state='details_complete'`,[user.user_id,form.legal_name,form.gstin,form.shop_address,form.pin,form.delivery]);
      if (!saved.rowCount) throw new CommerceError(409,'MERCHANT_STATE','Verify both contacts before editing the application.');
      await c.query('SELECT set_seller_return_cost($1,$2)',[form.delivery.return_cost_paise,user.user_id]);
    });
    res.status(204).end();
  });
  app.post(base+'/rules',owner,async (req,res)=>{
    const user:OrderActor=res.locals.user,form=fulfilmentInput(delivery,req.body);
    await tenant(user.organization_id,async c=>{
      const saved=await c.query(`UPDATE merchant_profile SET delivery=$2 WHERE owner_id=$1 AND state IN ('active','paused')`,
        [user.user_id,form]);
      if (!saved.rowCount) throw new CommerceError(409,'MERCHANT_STATE','An approved merchant is needed to edit rules.');
      await c.query('SELECT set_seller_return_cost($1,$2)',[form.return_cost_paise,user.user_id]);
    });
    res.status(204).end();
  });
  app.post(base+'/storefront',owner,async (req,res)=>{
    const user:OrderActor=res.locals.user;
    const {action}=fulfilmentInput(z.object({action:z.enum(['pause','resume','close'])}).strict(),req.body);
    const state={pause:'paused',resume:'active',close:'closed'}[action];
    await tenant(user.organization_id,async c=>{
      const saved=await c.query(`UPDATE merchant_profile SET state=$2 WHERE owner_id=$1 AND
        ($2='closed' AND state IN ('active','paused') OR $2='paused' AND state='active' OR
          $2='active' AND state='paused' AND operator_paused_at IS NULL)`,
        [user.user_id,state]);
      if (!saved.rowCount) throw new CommerceError(409,'MERCHANT_STATE','This storefront cannot make that change.');
      await c.query('INSERT INTO audit_event(organization_id,actor_id,action,request_id) VALUES($1,$2,$3,$4)',
        [user.organization_id,user.user_id,'merchant.'+action,res.locals.rid]);
    });
    res.status(204).end();
  });
  app.post(base+'/documents',owner,express.raw({type:()=>true,limit:'2mb',inflate:false}),async (req,res)=>{
    const user:OrderActor=res.locals.user;
    const image=photoType(req.body);
    const pdf=Buffer.isBuffer(req.body) && req.body.subarray(0,5).equals(Buffer.from('%PDF-'))
      && /%%EOF\s*$/.test(req.body.subarray(-1024).toString('latin1'));
    if (!image && !pdf) throw new CommerceError(422,'INVALID_DOCUMENT','Provide a PDF, JPG or PNG document.');
    const saved=await tenant(user.organization_id,c=>c.query(`INSERT INTO merchant_document(organization_id,content_type,content,created_at)
      SELECT organization_id,$2,$3,$4 FROM merchant_profile WHERE owner_id=$1 AND state='details_complete' RETURNING id`,
    [user.user_id,image?.mime ?? 'application/pdf',req.body,now()]));
    if (!saved.rowCount) throw new CommerceError(409,'MERCHANT_STATE','Verify both contacts before adding documents.');
    res.status(201).json(saved.rows[0]);
  });
  app.post(base+'/submit',owner,async (_req,res)=>{
    const user:OrderActor=res.locals.user;
    const {rows:[{code}]}=await tenant(user.organization_id,c=>c.query(
      'SELECT submit_merchant_profile($1,$2,$3) AS code',[user.organization_id,user.user_id,res.locals.rid]));
    if (code==='DETAILS_REQUIRED') throw new CommerceError(422,code,'Complete both verifications, the business details and the proof upload.');
    fulfilmentResult(code);
    res.status(204).end();
  });
  app.get(['/api/v1/operator/merchants','/api/v1/ops/merchants','/ops/merchants'],operator,async (req,res)=>{
    const user:OrderActor=res.locals.user;
    res.json(await tenant(user.organization_id,async c=>{
      await setOperator(c,user);
      return (await c.query(`SELECT ${profileFields}, (SELECT jsonb_agg(jsonb_build_object('id',d.id,'content_type',d.content_type))
        FROM merchant_document d WHERE d.organization_id=m.organization_id) AS documents
        FROM merchant_profile m WHERE state='under_review' OR ($1 AND state IN ('active','paused'))
        ORDER BY (state='under_review') DESC,organization_id LIMIT 100`,[!req.path.startsWith('/api/v1/operator/')])).rows;
    }));
  });
  app.post(['/api/v1/operator/merchants/:id/decision','/api/v1/ops/merchants/:id/decision','/ops/merchants/:id/decision'],operator,async (req,res)=>{
    const user:OrderActor=res.locals.user,id=fulfilmentInput(z.uuid(),req.params.id);
    const form=fulfilmentInput(z.object({action:z.enum(['approve','return']),note:z.string().trim().min(1).max(2000)}).strict(),req.body);
    const {rows:[{code}]}=await tenant(user.organization_id,async c=>{
      await setOperator(c,user);
      return c.query('SELECT review_merchant($1,$2,$3,$4) AS code',[id,form.action,form.note,res.locals.rid]);
    });
    if (code==='DUPLICATE_GSTIN') throw new CommerceError(409,code,'This GSTIN belongs to another active merchant.');
    fulfilmentResult(code);
    res.status(204).end();
  });
  app.get('/api/v1/merchant/documents/:id',allow('merchant_owner','operator'),async (req,res)=>{
    const user:OrderActor=res.locals.user,id=fulfilmentInput(z.uuid(),req.params.id);
    const {rows:[document]}=await tenant(user.organization_id,async c=>{
      await setOperator(c,user);
      return c.query('SELECT content_type,content FROM merchant_document WHERE id=$1',[id]);
    });
    if (!document) throw new CommerceError(404,'NOT_FOUND','Document not found.');
    const ext={'image/png':'png','image/jpeg':'jpg','application/pdf':'pdf'}[document.content_type as string] ?? 'bin';
    res.set({'Cache-Control':'private, no-store','Content-Security-Policy':"default-src 'none'; sandbox"})
      .attachment('merchant-proof.'+ext).type(document.content_type).send(document.content);
  });
}
