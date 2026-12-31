
import type { PoolClient } from 'pg';
import type { FeedOffer } from './feed-offers.js';

type Facts = {title:string;category:string;brand:string|null;model:string|null;gtin:string|null;variant:string;
  power_w:number|null;country_of_origin?:string|null};
type Candidate = Facts & {id:string};

export function validGtin(gtin:string) {
  if (!/^(?:\d{8}|\d{12}|\d{13}|\d{14})$/.test(gtin)) return false;
  const digits=[...gtin].reverse().map(Number);
  return digits.reduce((sum,digit,index)=>sum+digit*(index%2===0?1:3),0)%10===0;
}
const equal=(a:string|number|null,b:string|number|null)=>a!==null && a===b;
const words=(text:string)=>new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
const key=(text:string|undefined)=>text?.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu,'') || null;
function similarity(a:string,b:string) {
  const left=words(a),right=words(b);
  const shared=[...left].filter(word=>right.has(word)).length;
  return 2*shared/(left.size+right.size || 1);
}
export function matchPoints(row:Facts,product:Facts) {
  if (equal(row.gtin,product.gtin)) {
    return {points:100,conflict:row.category!==product.category ||
      (row.brand!==null && product.brand!==null && row.brand!==product.brand) ||
      (row.power_w!==null && product.power_w!==null && row.power_w!==product.power_w)};
  }
  if (row.category!==product.category) return {points:0,conflict:false};
  return {points:30*Number(equal(row.brand,product.brand))+40*Number(equal(row.model,product.model))+
    15*Number(equal(row.power_w,product.power_w))+10*Number(equal(row.variant,product.variant))+
    5*Number(similarity(row.title,product.title)>0.85),conflict:false};
}
export const matchDecision=(points:number,conflict=false)=>conflict ? 'review' : points>=90 ? 'joined' : points>=70 ? 'review' : 'new';

export async function applyCatalogueMatches(c:PoolClient,org:string,rows:FeedOffer[]) {
  for (const row of rows) {
    if (!row.gtin && !row.model) continue;
    const facts:Facts={
      title:row.title,category:row.category,brand:key(row.brand),model:key(row.model),
      gtin:row.gtin?.padStart(14,'0') ?? null,variant:key(row.label) ?? 'standard',
      power_w:row.power_confirmed===false ? null : row.power_w,country_of_origin:row.country_of_origin ?? null,
    };
    const {rows:[offer]}=await c.query(`SELECT o.id,m.facts=$2::jsonb AS unchanged FROM offer o
      LEFT JOIN LATERAL (SELECT facts FROM catalogue_match WHERE offer_id=o.id AND decision<>'superseded'
        ORDER BY revision DESC LIMIT 1) m ON true WHERE o.organization_id=$3 AND o.sku=$1`,[row.sku,facts,org]);
    if (offer.unchanged) continue;
    const {rows:candidates}=await c.query<Candidate>('SELECT * FROM catalogue_candidates($1,$2,$3)',[facts.gtin,facts.category,facts.model]);
    const ranked=candidates.map(candidate=>({candidate,barcode:equal(facts.gtin,candidate.gtin),...matchPoints(facts,candidate)}))
      .sort((a,b)=>b.points-a.points || Number(b.barcode)-Number(a.barcode) ||
        Number(b.conflict)-Number(a.conflict) || a.candidate.id.localeCompare(b.candidate.id));
    const best=ranked[0];
    const points=best?.points ?? 0;
    const decision=matchDecision(points,best?.conflict);
    let target=best?.candidate.id ?? null;
    if (decision==='new') {
      const {rows:[product]}=await c.query(`INSERT INTO catalogue_product
        (organization_id,title,category,brand,model,gtin,variant,power_w,country_of_origin,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,nullif(current_setting('app.now',true),'')::timestamptz) RETURNING id`,
      [org,facts.title,facts.category,facts.brand,facts.model,facts.gtin,facts.variant,facts.power_w,facts.country_of_origin]);
      target=product.id;
    }
    await c.query("UPDATE catalogue_match SET decision='superseded' WHERE offer_id=$1 AND decision='review'",[offer.id]);
    await c.query('UPDATE offer SET catalogue_product_id=$2,catalogue_held=$3 WHERE id=$1',
      [offer.id,decision==='review'?null:target,decision==='review']);
    await c.query(`INSERT INTO catalogue_match(organization_id,offer_id,candidate_id,decision,points,facts,note,decided_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,nullif(current_setting('app.now',true),'')::timestamptz)`,
    [org,offer.id,target,decision,points,facts,best?.conflict?'Barcode conflicts with the saved identity or confirmed power.':null]);
  }
}
