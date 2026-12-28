import type pg from 'pg';
import type { Agent } from './agent-profile.js';
import { CommerceError } from './catalogue.js';

interface SpendQuote {
  id: string;
  total_paise: number;
  category: string;
}

export function checkAgentOffer(profile: Agent, category: string, total: number) {
  if (!profile.categories.includes(category)) {
    throw new CommerceError(403, 'CATEGORY_NOT_ALLOWED', 'This agent cannot request that category.');
  }
  if (total > profile.order_limit_paise) {
    throw new CommerceError(403, 'ORDER_LIMIT', 'This quote exceeds the agent order limit.');
  }
}

export async function agentUsage(client: pg.PoolClient, profileId: string, now: Date, exclude?: string) {
  const { rows: [row] } = await client.query<{ spent: string; held: string; refunded: string }>(`WITH applicable AS (
    SELECT s.amount_paise,s.state,s.closed_at,q.id AS quote_id,q.organization_id
    FROM agent_spend s JOIN quote q ON (q.organization_id,q.id)=(s.organization_id,s.quote_id)
    WHERE s.profile_id=$1 AND s.quote_id IS DISTINCT FROM $3::uuid AND (
      (s.state='spent' AND s.closed_at BETWEEN
        (date_trunc('month',$2::timestamptz AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata') AND $2)
      OR (s.state='open' AND q.expires_at>$2 AND q.expired_at IS NULL AND q.superseded_at IS NULL)
    )
  ) SELECT coalesce(sum(a.amount_paise) FILTER (WHERE a.state='spent'),0) AS spent,
    coalesce(sum(a.amount_paise) FILTER (WHERE a.state='open'),0) AS held,
    coalesce(sum((SELECT sum(r.amount_paise) FROM customer_order o JOIN order_refund r
      ON (r.organization_id,r.order_id)=(o.organization_id,o.id)
      WHERE (o.organization_id,o.quote_id)=(a.organization_id,a.quote_id)
        AND r.completed_at BETWEEN a.closed_at AND $2)) FILTER (WHERE a.state='spent'),0) AS refunded
    FROM applicable a`, [profileId, now, exclude ?? null]);
  const refunded_paise = Number(row.refunded);
  const spent_paise = Number(row.spent) - refunded_paise, open_paise = Number(row.held);
  return { spent_paise, open_paise, refunded_paise, used_paise: spent_paise + open_paise };
}

// Callers lock the profile before the quote and use that policy snapshot for the entire transaction.
export async function mayRequest(client: pg.PoolClient, profile: Agent, quote: SpendQuote, now: Date) {
  if (!profile.scopes.includes('order.request')) {
    throw new CommerceError(403, 'SCOPE_MISSING', 'The agent profile lacks the approval request scope.');
  }
  checkAgentOffer(profile, quote.category, quote.total_paise);
  await client.query(`UPDATE agent_spend s SET state='released',closed_at=$2 FROM quote q
    WHERE s.profile_id=$1 AND s.state='open' AND q.id=s.quote_id
      AND (q.expires_at<=$2 OR q.expired_at IS NOT NULL OR q.superseded_at IS NOT NULL)`, [profile.id, now]);
  const usage = await agentUsage(client, profile.id, now, quote.id);
  if (usage.used_paise + quote.total_paise > profile.month_limit_paise) {
    throw new CommerceError(403, 'MONTH_LIMIT', 'This quote exceeds the agent monthly limit.');
  }
}

export async function openSpend(client: pg.PoolClient, profile: Agent, quote: SpendQuote, now: Date) {
  await mayRequest(client, profile, quote, now);
  await client.query(`INSERT INTO agent_spend(organization_id,profile_id,quote_id,amount_paise,state,opened_at)
    VALUES ($1,$2,$3,$4,'open',$5) ON CONFLICT (organization_id,quote_id) DO NOTHING`,
    [profile.organization_id, profile.id, quote.id, quote.total_paise, now]);
}
