import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import type { Agent } from './agent-profile.js';

const amount = z.number().int().min(1).max(2147483647);
export const limitChange = z.object({
  order_limit_paise: amount, month_limit_paise: amount, version: z.number().int().positive(),
}).strict().refine(input => input.month_limit_paise >= input.order_limit_paise, 'Monthly limit must cover the per-order limit');
type Limits = z.infer<typeof limitChange>;
const hash = (code: string) => createHash('sha256').update(code).digest('hex');

export function raisesLimit(profile: Agent, input: Limits) {
  return input.order_limit_paise > profile.order_limit_paise || input.month_limit_paise > profile.month_limit_paise;
}

export async function makeLimitCode(client: pg.PoolClient, profile: Agent, input: Limits, now: Date) {
  if (profile.revoked_at || profile.expires_at <= now) throw new CommerceError(409, 'PROFILE_INACTIVE', 'This agent has ended.');
  if (profile.version !== input.version) throw new CommerceError(409, 'VERSION_CONFLICT', 'Reload the profile before changing limits.');
  if (!raisesLimit(profile, input)) throw new CommerceError(400, 'CODE_NOT_NEEDED', 'A lower limit can be saved immediately.');
  const code = randomBytes(12).toString('base64url');
  const expires_at = new Date(now.getTime() + 5 * 60000);
  await client.query(`INSERT INTO agent_limit_challenge (organization_id,profile_id,version,code_hash,order_limit_paise,month_limit_paise,expires_at)
    VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
    profile.organization_id, profile.id, profile.version, hash(code), input.order_limit_paise, input.month_limit_paise, expires_at,
  ]);
  return { code, expires_at };
}

export async function requireLimitCode(client: pg.PoolClient, profile: Agent, input: Limits, code: string | undefined, now: Date) {
  if (!raisesLimit(profile, input)) return;
  if (!code) throw new CommerceError(403, 'LIMIT_CODE_REQUIRED', 'A one-time code is required to raise a limit.');
  const { rowCount } = await client.query(`UPDATE agent_limit_challenge SET consumed_at=$1
    WHERE profile_id=$2 AND version=$3 AND order_limit_paise=$4 AND month_limit_paise=$5
      AND code_hash=$6 AND consumed_at IS NULL AND expires_at>$1`,
    [now, profile.id, profile.version, input.order_limit_paise, input.month_limit_paise, hash(code)]);
  if (!rowCount) throw new CommerceError(403, 'LIMIT_CODE_INVALID', 'That code is invalid, used, or expired.');
}
