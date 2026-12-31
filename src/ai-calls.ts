import type pg from 'pg';
import type { Buyer } from './agent-profile.js';
import type { BuyerModelCall } from './buyer-interpreter.js';

export async function savedSearchPin(client: pg.PoolClient, buyer: Buyer) {
  const { rows: [address] } = await client.query<{ pin: string }>(`SELECT pin::text FROM buyer_address
    WHERE buyer_id=$1 ORDER BY label,id LIMIT 1`, [buyer.buyer_id]);
  return address?.pin;
}

export type ModelCall = Omit<BuyerModelCall,'task'> & {task: string};

export async function recordModelCalls(client: pg.PoolClient, org: string, trace: string, now: Date, calls: ModelCall[]) {
  await client.query(`INSERT INTO ai_call(organization_id,request_id,task,prompt_version,result,latency_ms,validation,occurred_at)
    SELECT $1,$2,task,prompt_version,result,latency_ms,validation,$3 FROM jsonb_to_recordset($4::jsonb)
    AS x(task text,prompt_version text,result text,latency_ms int,validation jsonb)`, [org, trace, now, JSON.stringify(calls)]);
}
