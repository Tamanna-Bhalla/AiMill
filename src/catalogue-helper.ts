import type { Routes } from './route-access.js';

import { createHash } from 'node:crypto';

import type { PoolClient } from 'pg';
import { z } from 'zod';
import { categories, CommerceError } from './catalogue.js';
import type { Clock } from './clock.js';
import type { Tenant } from './database.js';
import { fulfilmentInput, type OrderAccess, type OrderActor } from './fulfilment.js';
import { recordModelCalls } from './ai-calls.js';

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

type Source = CatalogueInput & { id: string; variant_id: string; power_w: number | null; power_confirmed: boolean };
type Draft = z.infer<typeof suggestion>;
type StoredDraft = Draft & { offer_id: string; id: string; state: 'suggested' };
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

async function readSources(c: PoolClient, organization: string, offers: string[], lock = false) {
  const { rows } = await c.query<Source>(`
    SELECT o.id,o.variant_id,p.title,p.category,coalesce(o.description,'') AS description,v.power_w,v.power_confirmed
    FROM offer o JOIN variant v ON (v.organization_id,v.id)=(o.organization_id,o.variant_id)
    JOIN product p ON (p.organization_id,p.id)=(v.organization_id,v.product_id)
    WHERE o.id=ANY($1::uuid[]) AND o.organization_id=$2 ORDER BY o.id ${lock ? 'FOR UPDATE OF o,v' : ''}`, [offers, organization]);
  if (!lock && rows.length!==offers.length) throw new CommerceError(404, 'NOT_FOUND', 'Offer not found.');
  return rows;
}

export function registerCatalogueHelper(app: Routes, tenant: Tenant, allow: OrderAccess, now: Clock,
  provider = mockCatalogueHelper) {
  const staff = allow('merchant_owner', 'catalogue_manager');
  const catalogue = '/api/v1/merchant/catalogue';
  const base = catalogue+'/:id/suggestions';

  async function generate(org: string, offers: string[], trace: string) {
    const before = await tenant(org,c=>readSources(c,org,offers));
    const attempts = new Map<string,Attempt & {latency_ms:number}>();
    const eligible = before.filter(source=>!source.power_confirmed || source.power_w===null);
    for (let first=0;first<eligible.length;first+=12) {
      await Promise.all(eligible.slice(first,first+12).map(async source=>{
        const started=performance.now();
        const attempt=await askProvider(provider,{category:source.category,title:source.title,description:source.description});
        attempts.set(source.id,{...attempt,latency_ms:Math.round(performance.now()-started)});
      }));
    }
    if (attempts.size) await tenant(org,c=>recordModelCalls(c,org,trace,now(),[...attempts.values()].map(attempt=>({
      task:'catalogue_helper',prompt_version:'catalogue-power-1',result:attempt.result,latency_ms:attempt.latency_ms,
      validation:{ok:attempt.result==='valid',issues:attempt.result==='invalid'?['invalid_suggestion']:[]},
    }))));
    const proposed=before.flatMap(row=>{
      const draft=attempts.get(row.id)?.draft;
      return draft ? [{offer_id:row.id,source_hash:sourceHash(row),...draft}] : [];
    });
    const saved=proposed.length ? await tenant(org,async c=>{
      const current=await readSources(c,org,proposed.map(row=>row.offer_id),true);
      const hashes=new Map(current.map(row=>[row.id,sourceHash(row)]));
      const fresh=proposed.filter(row=>hashes.get(row.offer_id)===row.source_hash);
      const {rows}=await c.query<StoredDraft>(`INSERT INTO catalogue_suggestion
        (organization_id,offer_id,source_hash,power_w,evidence,created_at)
        SELECT $1,offer_id,source_hash,power_w,evidence,$2 FROM jsonb_to_recordset($3::jsonb)
          AS x(offer_id uuid,source_hash text,power_w int,evidence text)
        ON CONFLICT(organization_id,offer_id) DO UPDATE SET id=gen_random_uuid(),source_hash=excluded.source_hash,
          power_w=excluded.power_w,evidence=excluded.evidence,state='suggested',created_at=excluded.created_at,confirmed_at=NULL
        RETURNING offer_id,id,power_w,evidence,state`,[org,now(),JSON.stringify(fresh)]);
      return new Map(rows.map(row=>[row.offer_id,row]));
    }) : new Map<string,StoredDraft>();
    return offers.map(id=>{
      const attempt=attempts.get(id), suggestion=saved.get(id) ?? null;
      const status = !attempt ? 'confirmed' : attempt.result!=='valid' ? attempt.result :
        suggestion ? 'suggested' : attempt.draft ? 'changed' : 'no_suggestion';
      return {offer_id:id,status,suggestion};
    });
  }

  app.post(catalogue+'/suggestions/batch',staff,async (req,res)=>{
    const {offer_ids}=fulfilmentInput(z.object({offer_ids:z.array(z.uuid()).min(1).max(200)
      .transform(ids=>ids.map(id=>id.toLowerCase())).refine(ids=>new Set(ids).size===ids.length,'Select unique offers.')}).strict(),req.body);
    const user:OrderActor=res.locals.user;
    res.json({results:await generate(user.organization_id,offer_ids,res.locals.rid)});
  });

  app.post(base, staff, async (req,res)=>{
    const offer = fulfilmentInput(z.uuid(),req.params.id).toLowerCase();
    const user:OrderActor=res.locals.user;
    const [result]=await generate(user.organization_id,[offer],res.locals.rid);
    if (result.status==='confirmed') throw new CommerceError(409,'POWER_CONFIRMED','This offer already has confirmed power.');
    if (result.status==='changed') throw new CommerceError(409,'OFFER_CHANGED','The offer changed during suggestion. Request a fresh suggestion.');
    if (result.status==='invalid') throw new CommerceError(422,'INVALID_SUGGESTION','The suggestion could not be verified against this offer.');
    if (result.status==='unavailable' || result.status==='timeout') throw new CommerceError(503,'HELPER_UNAVAILABLE','Suggestions are unavailable. Enter the verified power manually.');
    res.status(result.suggestion?201:200).json({suggestion:result.suggestion});
  });

  app.post(base + '/:suggestionId/confirm', staff, async (req, res) => {
    const { id: offer, suggestionId } = fulfilmentInput(z.object({ id: z.uuid(), suggestionId: z.uuid() }), req.params);
    const user: OrderActor = res.locals.user;
    const org = user.organization_id;
    await tenant(org, async c => {
      const [row] = await readSources(c, org, [offer], true);
      if (!row) throw new CommerceError(404,'NOT_FOUND','Offer not found.');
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
