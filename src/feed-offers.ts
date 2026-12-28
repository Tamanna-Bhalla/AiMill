import type pg from 'pg';

export interface FeedOffer {
  line: number;
  sku: string;
  title: string;
  category: string;
  label: string;
  power_w: number | null;
  price_paise: number;
  stock: number;
  pin_min: number;
  pin_max: number;
  delivery_paise: number;
  free_delivery_from_paise: number | null;
  delivery_days: number;
  return_policy: string;
  description: string | null;
  mrp_paise: number | null;
  updated_at: string;
}

const rowsDefinition = `jsonb_to_recordset($2::jsonb) AS r(line int, sku text, title text, category text,
  label text, power_w int, price_paise int, stock int, pin_min int, pin_max int, delivery_paise int,
  free_delivery_from_paise int, delivery_days int, return_policy text, description text, mrp_paise int, updated_at timestamptz)`;

export function lockInventory(client: pg.PoolClient, org: string) {
  return client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [org]);
}

export async function applyFeedOffers(client: pg.PoolClient, org: string, rows: FeedOffer[], source: string, full: boolean) {
  for (let start = 0; start < rows.length; start += 500) {
    const batch = JSON.stringify(rows.slice(start, start + 500));
    await client.query(`INSERT INTO product(organization_id,category,title)
      SELECT DISTINCT $1::uuid,category,title FROM ${rowsDefinition}
      ON CONFLICT (organization_id,category,title) DO NOTHING`, [org, batch]);
    await client.query(`INSERT INTO variant(organization_id,product_id,label,power_w)
      SELECT DISTINCT ON (p.id,r.label) $1::uuid,p.id,r.label,r.power_w FROM ${rowsDefinition}
      JOIN product p ON p.organization_id=$1 AND p.category=r.category AND p.title=r.title
      ORDER BY p.id,r.label,r.line DESC
      ON CONFLICT (organization_id,product_id,label) DO UPDATE SET power_w=excluded.power_w
      WHERE variant.power_w IS DISTINCT FROM excluded.power_w`, [org, batch]);
    await client.query(`INSERT INTO offer(organization_id,variant_id,sku,price_paise,stock,pin_min,pin_max,
        delivery_paise,free_delivery_from_paise,delivery_days,return_policy,description,mrp_paise,updated_at,stock_as_of,feed_source)
      SELECT $1,v.id,r.sku,r.price_paise,r.stock,r.pin_min,r.pin_max,
        r.delivery_paise,r.free_delivery_from_paise,r.delivery_days,r.return_policy,r.description,r.mrp_paise,r.updated_at,r.updated_at,$3
      FROM ${rowsDefinition}
      JOIN product p ON p.organization_id=$1 AND p.category=r.category AND p.title=r.title
      JOIN variant v ON v.organization_id=$1 AND v.product_id=p.id AND v.label=r.label
      ON CONFLICT (organization_id,sku) DO UPDATE SET variant_id=excluded.variant_id,price_paise=excluded.price_paise,
        stock=CASE WHEN excluded.stock_as_of>offer.stock_changed_at THEN excluded.stock ELSE offer.stock END,
        pin_min=excluded.pin_min,pin_max=excluded.pin_max,delivery_paise=excluded.delivery_paise,
        free_delivery_from_paise=excluded.free_delivery_from_paise,
        delivery_days=excluded.delivery_days,return_policy=excluded.return_policy,description=excluded.description,
        mrp_paise=excluded.mrp_paise,updated_at=excluded.updated_at,
        stock_as_of=excluded.stock_as_of,missing_runs=0,feed_source=CASE WHEN $4 THEN excluded.feed_source ELSE offer.feed_source END`,
      [org, batch, source, full]);
  }
}
