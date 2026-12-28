import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { categories, CommerceError } from './catalogue.js';
import { requireLimitCode } from './agent-limit-code.js';
import { agentUsage } from './agent-spend.js';

export interface Buyer {
  organization_id: string;
  buyer_id: string;
}

export interface AgentIdentity extends Buyer {
  id: string;
  token_id: string;
}

export interface Agent extends Buyer {
  id: string;
  name: string;
  version: number;
  scopes: string[];
  categories: string[];
  order_limit_paise: number;
  month_limit_paise: number;
  expires_at: Date;
  revoked_at: Date | null;
}

const scopes = ['catalogue.read', 'quote.create', 'order.request'] as const;
const limit = z.number().int().min(1).max(2147483647);
const policyFields = {
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(scopes)).min(1).max(scopes.length).transform(values => [...new Set(values)].sort()),
  categories: z.array(z.enum(categories)).min(1).max(categories.length).transform(values => [...new Set(values)].sort()),
  order_limit_paise: limit,
  month_limit_paise: limit,
  expires_at: z.iso.datetime({ offset: true }).transform(value => new Date(value)),
};
const validLimits = (policy: { order_limit_paise: number; month_limit_paise: number }) =>
  policy.month_limit_paise >= policy.order_limit_paise;
export const profileInput = z.object(policyFields).strict().refine(validLimits, 'Monthly limit must cover the per-order limit');
export const profileUpdate = z.object({ ...policyFields, version: z.number().int().positive(),
  limit_code: z.string().trim().regex(/^[a-zA-Z0-9_-]{16}$/).optional() }).strict()
  .refine(validLimits, 'Monthly limit must cover the per-order limit');

const profileColumns = 'id,organization_id,buyer_id,name,version,scopes,categories,order_limit_paise,month_limit_paise,expires_at,revoked_at';
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function audit(client: pg.PoolClient, buyer: Buyer, action: string, requestId: string) {
  await client.query('INSERT INTO audit_event(organization_id,actor_id,action,request_id) VALUES ($1,$2,$3,$4)',
    [buyer.organization_id, buyer.buyer_id, action, requestId]);
}

export async function agentIdentity(pool: pg.Pool, bearer: string | undefined, now: Date) {
  const token = bearer?.match(/^Bearer ([a-zA-Z0-9._~-]{32,256})$/i)?.[1];
  if (token) {
    const { rows: [identity] } = await pool.query<AgentIdentity>('SELECT * FROM agent_identity($1,$2)', [hashToken(token), now]);
    if (identity) return identity;
  }
  throw inactive();
}

function inactive() {
  return new CommerceError(401, 'PROFILE_INACTIVE', 'Agent credentials or profile are inactive.');
}

export async function ownedProfile(client: pg.PoolClient, buyer: Buyer, id: string, lock = false) {
  const { rows: [profile] } = await client.query<Agent>(`SELECT ${profileColumns} FROM agent_profile
    WHERE id=$1 AND buyer_id=$2 ${lock ? 'FOR UPDATE' : ''}`, [id, buyer.buyer_id]);
  if (!profile) throw new CommerceError(404, 'NOT_FOUND', 'Agent profile not found.');
  return profile;
}

export async function activeAgent(client: pg.PoolClient, buyer: Buyer, id: string, now: Date) {
  const profile = await ownedProfile(client, buyer, id, true);
  ensureAgentActive(profile, now);
  return profile;
}

export async function checkAgentToken(client: pg.PoolClient, profile: Agent, tokenId: string, now: Date) {
  ensureAgentActive(profile, now);
  const { rowCount } = await client.query(`SELECT 1 FROM agent_token WHERE id=$1 AND profile_id=$2 AND
    revoked_at IS NULL AND issued_at<=$3 AND expires_at>$3`, [tokenId, profile.id, now]);
  if (!rowCount) throw inactive();
}

export function ensureAgentActive(profile: Agent, now: Date) {
  if (profile.revoked_at || profile.expires_at <= now) throw inactive();
}

export async function listProfiles(client: pg.PoolClient, buyer: Buyer, now: Date) {
  const { rows } = await client.query<Agent>(`SELECT ${profileColumns} FROM agent_profile WHERE buyer_id=$1 ORDER BY name,id`,
    [buyer.buyer_id]);
  const profiles = [];
  for (const profile of rows) {
    profiles.push({ ...profile, ended: Boolean(profile.revoked_at || profile.expires_at <= now),
      usage: await agentUsage(client, profile.id, now) });
  }
  return profiles;
}

export async function profileActivity(client: pg.PoolClient, buyer: Buyer, id: string) {
  await ownedProfile(client, buyer, id);
  const { rows } = await client.query(`SELECT tool,status,outcome_code,started_at FROM agent_call
    WHERE profile_id=$1 ORDER BY started_at DESC,id DESC LIMIT 20`, [id]);
  return rows;
}

export async function profileHistory(client: pg.PoolClient, buyer: Buyer, id: string) {
  await ownedProfile(client, buyer, id);
  const { rows } = await client.query(`SELECT version,name,scopes,categories,order_limit_paise,month_limit_paise,expires_at,recorded_at
    FROM agent_profile_version WHERE profile_id=$1 ORDER BY version DESC`, [id]);
  return rows;
}

export async function createProfile(client: pg.PoolClient, buyer: Buyer, policy: z.infer<typeof profileInput>, now: Date, requestId: string) {
  if (policy.expires_at <= now) throw new CommerceError(400, 'BAD_EXPIRY', 'Profile expiry must be in the future.');
  const { rows: [profile] } = await client.query<Agent>(`INSERT INTO agent_profile
    (organization_id,buyer_id,name,scopes,categories,order_limit_paise,month_limit_paise,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${profileColumns}`, [
    buyer.organization_id, buyer.buyer_id, policy.name, policy.scopes, policy.categories,
    policy.order_limit_paise, policy.month_limit_paise, policy.expires_at,
  ]);
  await audit(client, buyer, 'agent.create', requestId);
  return profile;
}

export async function updateProfile(client: pg.PoolClient, buyer: Buyer, id: string,
  policy: z.infer<typeof profileUpdate>, now: Date, requestId: string) {
  const before = await ownedProfile(client, buyer, id, true);
  if (before.revoked_at) throw new CommerceError(409, 'PROFILE_REVOKED', 'This profile was revoked.');
  if (before.version !== policy.version) throw new CommerceError(409, 'VERSION_CONFLICT', 'The profile changed. Reload it before editing.');
  if (policy.expires_at <= now) throw new CommerceError(400, 'BAD_EXPIRY', 'Profile expiry must be in the future.');
  await requireLimitCode(client, before, policy, policy.limit_code, now);
  const { rows: [profile] } = await client.query<Agent>(`UPDATE agent_profile SET name=$2,scopes=$3,categories=$4,
    order_limit_paise=$5,month_limit_paise=$6,expires_at=$7 WHERE id=$1 RETURNING ${profileColumns}`, [
    id, policy.name, policy.scopes, policy.categories, policy.order_limit_paise, policy.month_limit_paise, policy.expires_at,
  ]);
  if (profile.version !== before.version) await audit(client, buyer, 'agent.update', requestId);
  let cancelled: CancelledQuote[] = [];
  if (profile.order_limit_paise < before.order_limit_paise || profile.month_limit_paise < before.month_limit_paise) {
    const { spent_paise } = await agentUsage(client, profile.id, now);
    let available = profile.month_limit_paise - spent_paise;
    const { rows: open } = await client.query<{ id: string; amount_paise: number }>(`SELECT q.id,s.amount_paise FROM agent_spend s
      JOIN quote q ON (q.organization_id,q.id)=(s.organization_id,s.quote_id)
      WHERE s.profile_id=$1 AND s.state='open' AND q.expires_at>$2 AND q.expired_at IS NULL AND q.superseded_at IS NULL
      ORDER BY s.opened_at,q.id`, [id, now]);
    const remove: string[] = [];
    for (const request of open) {
      if (request.amount_paise > profile.order_limit_paise || request.amount_paise > available) remove.push(request.id);
      else available -= request.amount_paise;
    }
    cancelled = await cancelAgentQuotes(client, id, now, 'limit_lowered', remove);
  }
  return { ...profile, cancelled, usage: await agentUsage(client, id, now) };
}

export async function issueToken(client: pg.PoolClient, buyer: Buyer, id: string, now: Date, requestId: string) {
  const profile = await activeAgent(client, buyer, id, now);
  const expires_at = new Date(Math.min(profile.expires_at.getTime(), now.getTime() + 30 * 60000));
  const token = randomBytes(32).toString('base64url');
  await client.query(`INSERT INTO agent_token(organization_id,profile_id,token_hash,issued_at,expires_at) VALUES ($1,$2,$3,$4,$5)`,
    [buyer.organization_id, id, hashToken(token), now, expires_at]);
  await audit(client, buyer, 'agent.issue_token', requestId);
  return { token, expires_at };
}

interface CancelledQuote { id: string; title: string; requested: boolean }

async function cancelAgentQuotes(client: pg.PoolClient, id: string, now: Date,
  reason: 'agent_revoked' | 'limit_lowered', subset?: string[]) {
  const { rows } = await client.query<CancelledQuote>(`UPDATE quote q SET cancelled_at=$1,superseded_at=$1,cancel_reason=$3
    WHERE q.agent_id=$2 AND q.superseded_at IS NULL AND q.expires_at>$1
      AND q.expired_at IS NULL AND ($4::uuid[] IS NULL OR q.id=ANY($4))
      AND NOT EXISTS (SELECT 1 FROM customer_order o WHERE o.quote_id=q.id)
    RETURNING q.id,q.title,q.requested_at IS NOT NULL AS requested`, [now, id, reason, subset ?? null]);
  await client.query(`UPDATE agent_spend SET state='released',closed_at=$1 WHERE profile_id=$2 AND state='open'
    AND ($3::uuid[] IS NULL OR quote_id=ANY($3))`, [now, id, subset ? rows.map(row => row.id) : null]);
  return rows;
}

export async function revokeProfile(client: pg.PoolClient, buyer: Buyer, id: string, now: Date, requestId: string) {
  const profile = await ownedProfile(client, buyer, id, true);
  if (profile.revoked_at) {
    const { rows } = await client.query<CancelledQuote>(`SELECT id,title,requested_at IS NOT NULL AS requested FROM quote
      WHERE agent_id=$1 AND cancelled_at=$2 AND cancel_reason='agent_revoked'`, [id, profile.revoked_at]);
    return { stopped_at: profile.revoked_at, cancelled: rows };
  }
  await client.query('UPDATE agent_profile SET revoked_at=$1 WHERE id=$2', [now, id]);
  await client.query('UPDATE agent_token SET revoked_at=$1 WHERE profile_id=$2 AND revoked_at IS NULL', [now, id]);
  const cancelled = await cancelAgentQuotes(client, id, now, 'agent_revoked');
  await audit(client, buyer, 'agent.revoke', requestId);
  return { stopped_at: now, cancelled };
}
