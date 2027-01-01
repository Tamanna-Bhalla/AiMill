import type { Routes } from './route-access.js';

import { createHash,randomBytes } from 'node:crypto';

import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import type { Clock } from './clock.js';
import type { Tenant } from './database.js';
import { fulfilmentInput,type OrderAccess,type OrderActor } from './fulfilment.js';
import type { MerchantCodeDelivery } from './merchant-onboarding.js';

export type VerifySettlementToken=(token:string)=>boolean|Promise<boolean>;
const tokenForm=z.object({token:z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{15,160}$/)}).strict();
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const securityNotice='A settlement account change is scheduled. If you did not request it, contact ShopSherpa support.';

export async function settlementAccountAt(c:PoolClient,org:string,stamp:Date) {
  const {rows:[account]}=await c.query(`SELECT id,verified_at,effective_at FROM merchant_settlement_account
    WHERE organization_id=$1 AND effective_at<=$2 ORDER BY effective_at DESC,id LIMIT 1`,[org,stamp]);
  return account ?? null;
}

export function registerMerchantSettlement(app:Routes,tenant:Tenant,allow:OrderAccess,now:Clock,
  deliver?:MerchantCodeDelivery,verify?:VerifySettlementToken) {
  const owner=allow('merchant_owner'),base='/api/v1/merchant/settlement';
  app.get(base,owner,async (_req,res)=>{
    const user:OrderActor=res.locals.user,stamp=now();
    res.json(await tenant(user.organization_id,async c=>{
      const {rows:pending}=await c.query(`SELECT id,verified_at,effective_at FROM merchant_settlement_account
        WHERE organization_id=$1 AND effective_at>$2 ORDER BY effective_at,id`,[user.organization_id,stamp]);
      return {enabled:!!deliver && !!verify,current:await settlementAccountAt(c,user.organization_id,stamp),pending,
        security_notice:pending.length ? securityNotice : null};
    }));
  });
  app.post(base+'/code',owner,async (req,res)=>{
    if (!deliver || !verify) throw new CommerceError(503,'SETTLEMENT_UNAVAILABLE','Settlement verification is unavailable.');
    const user:OrderActor=res.locals.user,{token}=fulfilmentInput(tokenForm,req.body);
    if (!await verify(token)) throw new CommerceError(422,'INVALID_SETTLEMENT_TOKEN','Use a verified payment partner token.');
    const code=randomBytes(12).toString('base64url');
    const address=await tenant(user.organization_id,async c=>{
      const {rows:[merchant]}=await c.query(`SELECT email FROM merchant_profile WHERE owner_id=$1 AND
        verified_email_at IS NOT NULL AND state IN ('active','paused') FOR UPDATE`,[user.user_id]);
      if (!merchant) throw new CommerceError(409,'MERCHANT_STATE','An approved merchant and verified email are required.');
      const result=await c.query(`INSERT INTO merchant_challenge(organization_id,purpose,code_hash,context,issued_at,expires_at)
        VALUES($1,'settlement',$2,$3,$4,$4::timestamptz+interval '10 minutes') ON CONFLICT(organization_id,purpose)
        DO UPDATE SET code_hash=excluded.code_hash,context=excluded.context,issued_at=excluded.issued_at,expires_at=excluded.expires_at
        WHERE merchant_challenge.issued_at<=excluded.issued_at-interval '1 minute'`,[user.organization_id,hash(code),hash(token),now()]);
      if (!result.rowCount) throw new CommerceError(429,'RATE_LIMIT','Wait one minute before requesting another code.');
      return merchant.email as string;
    });
    await deliver('email',address,code);
    res.status(202).json({sent:true});
  });
  app.post(base+'/verify',owner,async (req,res)=>{
    if (!deliver || !verify) throw new CommerceError(503,'SETTLEMENT_UNAVAILABLE','Settlement verification is unavailable.');
    const user:OrderActor=res.locals.user;
    const {token,code}=fulfilmentInput(tokenForm.extend({code:z.string().min(1).max(100)}).strict(),req.body);
    const result=await tenant(user.organization_id,async c=>{
      const merchant=await c.query(`SELECT owner_id FROM merchant_profile WHERE owner_id=$1 AND verified_email_at IS NOT NULL
        AND state IN ('active','paused') FOR UPDATE`,[user.user_id]);
      if (!merchant.rowCount) throw new CommerceError(409,'MERCHANT_STATE','An approved merchant and verified email are required.');
      const stamp=now();
      const redeemed=await c.query(`DELETE FROM merchant_challenge WHERE purpose='settlement'
        AND code_hash=$1 AND context=$2 AND expires_at>$3`,[hash(code),hash(token),stamp]);
      if (!redeemed.rowCount) throw new CommerceError(422,'CODE_INVALID','This code is invalid, used or expired.');
      const {rows:[prior]}=await c.query(`SELECT EXISTS(SELECT 1 FROM merchant_settlement_account WHERE organization_id=$1) AS any`,
        [user.organization_id]);
      const effective=prior.any ? new Date(stamp.getTime()+86_400_000) : stamp;
      const {rows:[inserted]}=await c.query(`INSERT INTO merchant_settlement_account
        (organization_id,partner_token,fingerprint,verified_at,effective_at) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT (organization_id,fingerprint) DO NOTHING RETURNING id,effective_at`,
      [user.organization_id,token,hash(token),stamp,effective]);
      if (!inserted) throw new CommerceError(409,'SETTLEMENT_EXISTS','This payment account has already been verified.');
      await c.query('INSERT INTO audit_event(organization_id,actor_id,action,request_id) VALUES($1,$2,$3,$4)',
        [user.organization_id,user.user_id,prior.any?'merchant.settlement.scheduled':'merchant.settlement.verified',res.locals.rid]);
      return inserted;
    });
    res.status(201).json(result);
  });
}
