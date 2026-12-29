import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { SearchInput, searchOffers } from './offer-search.js';

function redact(value?: string) {
  return value?.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,'[email]')
    .replace(/(?:\+91[- ]?)?\b\d{5}[- ]?\d{5}\b/g,'[phone]') ?? null;
}

export async function recordSearch(client: pg.PoolClient, org: string, filters: SearchInput,
  results: Awaited<ReturnType<typeof searchOffers>>, time: Date, query?: string) {
  const id = randomUUID();
  await client.query(`INSERT INTO search_session(id,organization_id,query,filters,ranking_version,created_at)
    VALUES ($1,$2,$3,$4,$5,$6)`, [id,org,redact(query ?? filters.q),
    { ...filters, q: redact(filters.q) ?? undefined },results.ranking_version,time]);
  if (!results.offers.length) return;
  await client.query(`INSERT INTO search_result(organization_id,search_id,position,offer_id,score,score_parts)
    SELECT $1,$2,position,offer_id,score,score_parts FROM jsonb_to_recordset($3::jsonb)
    AS r(position int,offer_id uuid,score numeric,score_parts jsonb)`, [org,id,
    JSON.stringify(results.offers.map(({ offer_id,score,score_parts }, i) => ({ offer_id,score,score_parts,position: i+1 })))]);
}
