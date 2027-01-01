import type { Routes } from './route-access.js';

import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import type { Tenant } from './database.js';
import { fulfilmentInput,type OrderAccess,type OrderActor } from './fulfilment.js';
import { setOperator } from './merchant-onboarding.js';

const paths=(suffix:string)=>['/api/v1/ops'+suffix,'/ops'+suffix];
const note=z.string().trim().min(1,'Enter a decision note.').max(2000);
const stop=z.object({agent_key:z.string().min(1).max(100).optional(),profile_id:z.uuid().optional(),note}).strict()
  .refine(target=>Boolean(target.agent_key)!==Boolean(target.profile_id),'Select one agent.');
const pause=z.object({action:z.enum(['pause','restore']),note}).strict();
const resolve=z.object({note}).strict();

function requireDecision(code:string,message:string) {
  if (code==='OK') return;
  if (code==='NOT_FOUND') throw new CommerceError(404,code,'This item is unavailable.');
  if (code==='NOTE_REQUIRED') throw new CommerceError(400,code,'Enter a decision note.');
  throw new CommerceError(409,code,message);
}

export function registerOperations(app:Routes,tenant:Tenant,allow:OrderAccess) {
  const operator=allow('operator');
  const operate=<T>(user:OrderActor,work:(client:PoolClient)=>Promise<T>)=>
    tenant(user.organization_id,async c=>{await setOperator(c,user);return work(c);});

  app.get(paths('/agents'),operator,async (_req,res)=>{
    const {rows:agents}=await operate(res.locals.user,c=>c.query("SELECT * FROM ops_agent_overview(current_setting('app.now')::timestamptz)"));
    res.json({agents});
  });
  app.post(paths('/agents/stop'),operator,async (req,res)=>{
    const form=fulfilmentInput(stop,req.body);
    const {rows:[result]}=await operate(res.locals.user,c=>c.query('SELECT * FROM ops_stop_agent($1,$2,$3,$4)',
      [form.agent_key ?? null,form.profile_id ?? null,form.note,res.locals.rid]));
    requireDecision(result.code,'This agent could not be stopped.');
    res.json({stopped_profiles:result.stopped_profiles});
  });
  app.post(paths('/merchants/:id/pause'),operator,async (req,res)=>{
    const id=fulfilmentInput(z.uuid(),req.params.id),form=fulfilmentInput(pause,req.body);
    const {rows:[{code}]}=await operate(res.locals.user,c=>c.query('SELECT ops_set_merchant_pause($1,$2,$3,$4) AS code',
      [id,form.action==='pause',form.note,res.locals.rid]));
    requireDecision(code,'This storefront is no longer in the required state.');
    res.status(204).end();
  });
  app.get(paths('/disputes'),operator,async (_req,res)=>{
    res.json(await operate(res.locals.user,async c=>{
      const {rows:disputes}=await c.query('SELECT * FROM ops_disputes()');
      const {rows:payment_exceptions}=await c.query('SELECT * FROM ops_payment_exceptions()');
      return {disputes,payment_exceptions};
    }));
  });
  app.post(paths('/disputes/:id/resolve'),operator,async (req,res)=>{
    const id=fulfilmentInput(z.uuid(),req.params.id),form=fulfilmentInput(resolve,req.body);
    const {rows:[{code}]}=await operate(res.locals.user,c=>c.query('SELECT ops_resolve_dispute($1,$2,$3) AS code',
      [id,form.note,res.locals.rid]));
    requireDecision(code,'This dispute is no longer open.');
    res.status(204).end();
  });
  app.get(paths('/history'),operator,async (_req,res)=>{
    const {rows:events}=await operate(res.locals.user,c=>c.query('SELECT * FROM ops_history()'));
    res.json({events});
  });
}
