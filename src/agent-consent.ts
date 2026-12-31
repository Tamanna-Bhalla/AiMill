import type pg from 'pg';
import { z } from 'zod';
import { audit, createProfile, issueToken, type Buyer } from './agent-profile.js';
import { categories, CommerceError } from './catalogue.js';

const mitra = {
  key: 'mitra',
  name: 'Mitra',
  developer: 'AI Mill',
  notice_version: 'mitra-demo-1',
  notice: 'Mitra uses your token to search the catalogue. If you allow purchase requests, it may prepare quotes and ask you to approve. Every purchase needs your approval. Mitra does not receive your address, phone or email. You can stop access in My agents.',
};
const defaults = { validity_days: 90, approval_mode: 'every_purchase' as const, allow_purchase_requests: false,
  order_limit_paise: 400000, month_limit_paise: 1000000, categories: [...categories] };

export const consentInput = z.object({
  notice_version: z.string().min(1).max(100),
  consent: z.literal(true),
  allow_purchase_requests: z.boolean().default(false),
  validity_days: z.number().int().min(1).max(90).default(90),
}).strict();

export function consentDetails(key: string) {
  if (key !== mitra.key) throw new CommerceError(404, 'CONNECT_NOT_FOUND', 'This agent is unavailable for connection.');
  return { agent: mitra, defaults };
}

export async function connectAgent(client: pg.PoolClient, buyer: Buyer, key: string,
  input: z.infer<typeof consentInput>, now: Date, requestId: string) {
  const { agent } = consentDetails(key);
  if (input.notice_version !== agent.notice_version) {
    throw new CommerceError(409, 'NOTICE_CHANGED', 'The notice changed. Read the current notice before connecting.');
  }
  await client.query('SELECT pg_advisory_xact_lock_shared(hashtextextended($1,7))', [key]);
  const { rows: [{ stopped }] } = await client.query('SELECT registered_agent_stopped($1) AS stopped', [key]);
  if (stopped) throw new CommerceError(409, 'AGENT_STOPPED', 'ShopSherpa has stopped connections to this agent.');
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,2))', [buyer.buyer_id + ':' + key]);
  const existing = await client.query(`SELECT 1 FROM agent_consent r JOIN agent_profile p
    ON (p.organization_id,p.id)=(r.organization_id,r.profile_id) WHERE r.buyer_id=$1 AND r.agent_key=$2
      AND p.revoked_at IS NULL AND p.expires_at>$3`, [buyer.buyer_id, key, now]);
  if (existing.rowCount) throw new CommerceError(409, 'ALREADY_CONNECTED', 'This agent is already connected. Manage it in My agents.');
  const profile = await createProfile(client, buyer, {
    name: agent.name, categories: defaults.categories,
    scopes: input.allow_purchase_requests ? ['catalogue.read','quote.create','order.request'] : ['catalogue.read'],
    order_limit_paise: defaults.order_limit_paise, month_limit_paise: defaults.month_limit_paise,
    expires_at: new Date(now.getTime() + input.validity_days * 86400000),
  }, now, requestId);
  await client.query(`INSERT INTO agent_consent (organization_id,buyer_id,profile_id,agent_key,agent_name,developer,
      notice_version,notice_text,accepted_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [
    buyer.organization_id,buyer.buyer_id,profile.id,key,agent.name,agent.developer,agent.notice_version,agent.notice,now,
  ]);
  const token = await issueToken(client, buyer, profile.id, now, requestId);
  await audit(client, buyer, 'agent.consent', requestId);
  return { profile_id: profile.id, notice_version: agent.notice_version, ...token };
}
