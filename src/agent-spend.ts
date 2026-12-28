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

// Callers lock the profile before the quote and use that policy snapshot for the entire transaction.
export async function mayRequest(client: pg.PoolClient, profile: Agent, quote: SpendQuote, now: Date) {
  if (!profile.scopes.includes('order.request')) {
    throw new CommerceError(403, 'SCOPE_MISSING', 'The agent profile lacks the approval request scope.');
  }
  checkAgentOffer(profile, quote.category, quote.total_paise);
  await client.query(`UPDATE agent_spend s SET state='released',closed_at=$2 FROM quote q
    WHERE s.profile_id=$1 AND s.state='open' AND q.id=s.quote_id
      AND (q.expires_at<=$2 OR q.expired_at IS NOT NULL OR q.superseded_at IS NOT NULL)`, [profile.id, now]);
  const { rows: [{ used }] } = await client.query<{ used: string }>(`
    SELECT coalesce(sum(amount_paise),0) AS used FROM agent_spend
    WHERE profile_id=$1 AND quote_id<>$3 AND (
      state='open' OR (state='spent' AND closed_at >=
        date_trunc('month',$2::timestamptz AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata')
    )`, [profile.id, now, quote.id]);
  if (Number(used) + quote.total_paise > profile.month_limit_paise) {
    throw new CommerceError(403, 'MONTH_LIMIT', 'This quote exceeds the agent monthly limit.');
  }
}

export async function openSpend(client: pg.PoolClient, profile: Agent, quote: SpendQuote, now: Date) {
  await mayRequest(client, profile, quote, now);
  await client.query(`INSERT INTO agent_spend(organization_id,profile_id,quote_id,amount_paise,state,opened_at)
    VALUES ($1,$2,$3,$4,'open',$5) ON CONFLICT (organization_id,quote_id) DO NOTHING`,
    [profile.organization_id, profile.id, quote.id, quote.total_paise, now]);
}
