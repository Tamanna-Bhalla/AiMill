import { createPublicKey, verify } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { audit, type Buyer } from './agent-profile.js';
import { CommerceError } from './catalogue.js';
import { decodeFeedText } from './feed-format.js';
import { lockInventory } from './feed-offers.js';

export const stockKeyInput = z.object({ public_key: z.string().trim().max(512).startsWith('-----BEGIN PUBLIC KEY-----') }).strict();
export const stockPath = '/api/v1/merchant/offers/stock';
const stockBatch = z.object({ items: z.array(z.object({
  sku: z.string().trim().min(1).max(64), stock: z.number().int().min(0).max(1000000),
  updated_at: z.iso.datetime({ offset: true }),
}).strict()).min(1).max(500),
}).strict().refine(input => new Set(input.items.map(item => item.sku)).size === input.items.length, 'Duplicate SKU in stock batch.');

export function stockSignatureBytes(org: string, timestamp: string, raw: Buffer) {
  return Buffer.concat([Buffer.from(`PATCH\n${stockPath}\n${org}\n${timestamp}\n`), raw]);
}

export async function registerStockKey(client: pg.PoolClient, merchant: Buyer, pem: string, time: Date, requestId: string) {
  let publicKey;
  try { publicKey = createPublicKey(pem); } catch { /* Report only the key format. */ }
  if (publicKey?.asymmetricKeyType !== 'ed25519') {
    throw new CommerceError(422, 'INVALID_STOCK_KEY', 'Register an Ed25519 PEM public key.');
  }
  await lockInventory(client, merchant.organization_id);
  const values = [merchant.organization_id, publicKey.export({ type: 'spki', format: 'pem' }), time];
  const updated = await client.query('UPDATE merchant_stock_key SET public_key=$2,registered_at=$3 WHERE organization_id=$1', values);
  if (!updated.rowCount) {
    await client.query('INSERT INTO merchant_stock_key (organization_id,public_key,registered_at) VALUES ($1,$2,$3)', values);
  }
  await audit(client, merchant, 'stock.key.register', requestId);
}

export async function applySignedStock(client: pg.PoolClient, org: string, timestamp: string | undefined,
  signature: string | undefined, raw: unknown, now: Date) {
  const invalid = () => new CommerceError(401, 'BAD_STOCK_SIGNATURE', 'The stock signature is invalid or expired.');
  if (!timestamp || !z.iso.datetime({ offset: true }).safeParse(timestamp).success ||
      Math.abs(now.getTime() - Date.parse(timestamp)) > 300000 || !signature || !/^[A-Za-z0-9_-]{86}$/.test(signature) ||
      !Buffer.isBuffer(raw)) throw invalid();

  await lockInventory(client, org);
  const { rows: [{ public_key }] } = await client.query<{ public_key: string | null }>('SELECT active_stock_key($1) AS public_key', [org]);
  if (!public_key || !verify(null, stockSignatureBytes(org, timestamp, raw), public_key, Buffer.from(signature, 'base64url'))) throw invalid();
  let data: unknown;
  try { data = JSON.parse(decodeFeedText(raw)); } catch { throw new CommerceError(400, 'BAD_STOCK_BATCH', 'Send a valid UTF-8 JSON stock batch.'); }
  const result = stockBatch.safeParse(data);
  if (!result.success) throw new CommerceError(400, 'BAD_STOCK_BATCH', 'Send 1 to 500 valid, distinct stock items.');
  const { items } = result.data;
  if (items.some(item => Date.parse(item.updated_at)>now.getTime())) {
    throw new CommerceError(422, 'STOCK_TIME_IN_FUTURE', 'Stock times cannot be in the future.');
  }
  const { rows: [report] } = await client.query(`
    WITH incoming AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS x(sku text,stock int,updated_at timestamptz)),
    existing AS MATERIALIZED (SELECT o.sku FROM offer o JOIN incoming i USING(sku)),
    changed AS (
      UPDATE offer o SET stock=CASE WHEN i.updated_at>o.stock_changed_at THEN i.stock ELSE o.stock END,
        stock_as_of=i.updated_at, missing_runs=0 FROM incoming i WHERE o.sku=i.sku AND o.stock_as_of<i.updated_at RETURNING o.sku
    )
    SELECT (SELECT count(*)::int FROM changed) AS updated,
      (SELECT count(*)::int FROM existing) - (SELECT count(*)::int FROM changed) AS ignored_older,
      ARRAY(SELECT sku FROM incoming EXCEPT SELECT sku FROM existing ORDER BY sku) AS unknown_skus`, [JSON.stringify(items)]);
  return report;
}
