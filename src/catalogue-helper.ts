
import { createHash } from 'node:crypto';
import type { Express } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { categories, CommerceError } from './catalogue.js';
import type { Clock } from './clock.js';
import type { Tenant } from './database.js';
import { fulfilmentInput, type OrderAccess, type OrderActor } from './fulfilment.js';

type CatalogueInput = { category: typeof categories[number]; title: string; description: string };
export interface CatalogueHelperProvider {
  suggest(input: CatalogueInput, signal: AbortSignal): Promise<unknown> | unknown;
}

const suggestion = z.object({
  power_w: z.number().int().min(1).max(10000),
  evidence: z.string().trim().min(1).max(200),
}).strict();
const providerOutput = suggestion.nullable();
const powerMentions = (text: string) =>
  [...text.matchAll(/\b(\d{1,5})\s*(?:watts?|w)\b/gi)].filter(match => Number(match[1]) > 0 && Number(match[1]) <= 10000);

export const mockCatalogueHelper: CatalogueHelperProvider = {
  suggest({ title, description }) {
    const mentions = powerMentions(title + '\n' + description);
    if (new Set(mentions.map(match => Number(match[1]))).size !== 1) return null;
    const [text, watts] = mentions[0];
    return { power_w: Number(watts), evidence: text };
  },
};

type Source = CatalogueInput & { variant_id: string; power_w: number | null; power_confirmed: boolean };
type Attempt =
  | { result: 'valid'; draft: z.infer<typeof providerOutput> }
  | { result: 'invalid' | 'timeout' | 'unavailable'; draft: null };

function sourceHash(row: Source) {
  return createHash('sha256').update(JSON.stringify([
    row.variant_id, row.title, row.category, row.description, row.power_w, row.power_confirmed,
  ])).digest('hex');
}

async function askProvider(provider: CatalogueHelperProvider, input: CatalogueInput): Promise<Attempt> {
  const abort = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { abort.abort(); reject(new Error('Catalogue Helper timed out')); }, 3000);
  });
  try {
    const output = await Promise.race([
      Promise.resolve().then(() => provider.suggest(input, abort.signal)), deadline,
    ]);
    const parsed = providerOutput.safeParse(output);
    if (!parsed.success) return { result: 'invalid', draft: null };
    const draft = parsed.data;
    if (draft && (!(input.title.includes(draft.evidence) || input.description.includes(draft.evidence)) ||
        !powerMentions(draft.evidence).some(match => Number(match[1]) === draft.power_w))) {
      return { result: 'invalid', draft: null };
    }
    return { result: 'valid', draft };
  } catch {
    return { result: abort.signal.aborted ? 'timeout' : 'unavailable', draft: null };
  } finally {
    clearTimeout(timer);
  }
}

async function readSource(c: PoolClient, organization: string, offer: string, lock = false) {
  const { rows: [row] } = await c.query<Source>(`
    SELECT o.variant_id,p.title,p.category,coalesce(o.description,'') AS description,v.power_w,v.power_confirmed
    FROM offer o JOIN variant v ON (v.organization_id,v.id)=(o.organization_id,o.variant_id)
    JOIN product p ON (p.organization_id,p.id)=(v.organization_id,v.product_id)
    WHERE o.id=$1 AND o.organization_id=$2 ${lock ? 'FOR UPDATE OF o,v' : ''}`, [offer, organization]);
  if (!row) throw new CommerceError(404, 'NOT_FOUND', 'Offer not found.');
  return row;
}

export function registerCatalogueHelper(app: Express, tenant: Tenant, allow: OrderAccess, now: Clock,
  provider = mockCatalogueHelper) {
  const staff = allow('merchant_owner', 'catalogue_manager');
  const base = '/api/v1/merchant/catalogue/:id/suggestions';

  app.post(base, staff, async (req, res) => {
    const offer = fulfilmentInput(z.uuid(), req.params.id);
    const user: OrderActor = res.locals.user;
    const org = user.organization_id;
    const before = await tenant(org, c => readSource(c, org, offer));
    if (before.power_confirmed && before.power_w !== null) {
      throw new CommerceError(409, 'POWER_CONFIRMED', 'This offer already has confirmed power.');
    }
    const started = performance.now();
    const attempt = await askProvider(provider, { category: before.category, title: before.title, description: before.description });
    const latency = Math.round(performance.now() - started);
    await tenant(org, c => c.query(`INSERT INTO ai_call
      (organization_id,request_id,task,prompt_version,result,latency_ms,validation,occurred_at)
      VALUES ($1,$2,'catalogue_helper','catalogue-power-1',$3,$4,$5,$6)`,
    [org, res.locals.rid, attempt.result, latency, JSON.stringify({ accepted: !!attempt.draft }), now()]));
    if (attempt.result === 'invalid') throw new CommerceError(422, 'INVALID_SUGGESTION', 'The suggestion could not be verified against this offer.');
    if (attempt.result !== 'valid') throw new CommerceError(503, 'HELPER_UNAVAILABLE', 'Suggestions are unavailable. Enter the verified power manually.');
    if (!attempt.draft) return res.json({ suggestion: null });
    const { power_w, evidence } = attempt.draft;
    const draft = await tenant(org, async c => {
      const current = await readSource(c, org, offer, true);
      if (sourceHash(current) !== sourceHash(before)) {
        throw new CommerceError(409, 'OFFER_CHANGED', 'The offer changed during suggestion. Request a fresh suggestion.');
      }
      const { rows: [row] } = await c.query(`INSERT INTO catalogue_suggestion
        (organization_id,offer_id,source_hash,power_w,evidence,created_at)
        VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT(organization_id,offer_id) DO UPDATE SET id=gen_random_uuid(),source_hash=excluded.source_hash,
          power_w=excluded.power_w,evidence=excluded.evidence,state='suggested',created_at=excluded.created_at,confirmed_at=NULL
        RETURNING id,power_w,evidence,state`, [org, offer, sourceHash(before), power_w, evidence, now()]);
      return row;
    });
    res.status(201).json({ suggestion: draft });
  });

  app.post(base + '/:suggestionId/confirm', staff, async (req, res) => {
    const { id: offer, suggestionId } = fulfilmentInput(z.object({ id: z.uuid(), suggestionId: z.uuid() }), req.params);
    const user: OrderActor = res.locals.user;
    const org = user.organization_id;
    await tenant(org, async c => {
      const row = await readSource(c, org, offer, true);
      const { rows: [draft] } = await c.query('SELECT * FROM catalogue_suggestion WHERE id=$1 AND offer_id=$2', [suggestionId, offer]);
      if (!draft) throw new CommerceError(404, 'NOT_FOUND', 'Suggestion not found.');
      if (draft.state === 'confirmed') return;
      if (draft.source_hash !== sourceHash(row)) {
        throw new CommerceError(409, 'OFFER_CHANGED', 'The offer changed. Review its current power before confirming.');
      }
      await c.query('UPDATE variant SET power_w=$1,power_confirmed=true WHERE id=$2', [draft.power_w, row.variant_id]);
      await c.query("UPDATE catalogue_suggestion SET state='confirmed',confirmed_at=$1 WHERE id=$2", [now(), suggestionId]);
      await c.query('INSERT INTO audit_event(organization_id,actor_id,action,request_id) VALUES ($1,$2,$3,$4)',
        [org, user.user_id, 'catalogue.suggestion.confirm', res.locals.rid]);
    });
    res.status(204).end();
  });
}
