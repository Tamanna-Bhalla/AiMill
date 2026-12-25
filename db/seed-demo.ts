import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import argon2 from 'argon2';
import pg from 'pg';

export const demo = {
  merchantOrgId: 'c0000000-0000-4000-8000-000000000001',
  buyerOrgId: 'c0000000-0000-4000-8000-000000000002',
  merchantId: 'c0000000-0000-4000-8000-000000000003',
  buyerId: 'c0000000-0000-4000-8000-000000000004',
  agentId: 'c0000000-0000-4000-8000-000000000005',
  merchantEmail: 'ashok@sahyadri.example',
  buyerEmail: 'neha@buyer.example',
};

export async function seedDemo(pool: pg.Pool, merchantPassword: string, buyerPassword: string, agentToken: string) {
  if (merchantPassword.length < 12 || buyerPassword.length < 12 || merchantPassword === buyerPassword || agentToken.length < 32) {
    throw new Error('Supply distinct demo passwords of at least 12 characters and a token of at least 32 characters');
  }
  const [merchantHash, buyerHash] = await Promise.all([merchantPassword, buyerPassword].map(
    password => argon2.hash(password, { type: argon2.argon2id })));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`INSERT INTO organization (id, name) VALUES ($1, 'Sahyadri Home Store'), ($2, 'Neha Kapoor')
      ON CONFLICT (id) DO NOTHING`, [demo.merchantOrgId, demo.buyerOrgId]);
    await client.query(`INSERT INTO app_user (id, organization_id, email, full_name, password_hash, roles)
      VALUES ($1, $2, $3, 'Ashok Deshpande', $4, ARRAY['merchant_owner']),
        ($5, $6, $7, 'Neha Kapoor', $8, ARRAY['consumer'])
      ON CONFLICT (id) DO NOTHING`, [
      demo.merchantId, demo.merchantOrgId, demo.merchantEmail, merchantHash,
      demo.buyerId, demo.buyerOrgId, demo.buyerEmail, buyerHash,
    ]);
    await client.query(`INSERT INTO agent_profile
        (id, organization_id, buyer_id, name, token_hash, scopes, categories, order_limit_paise, month_limit_paise, expires_at)
      VALUES ($1, $2, $3, 'Mitra', $4, ARRAY['catalogue.read','quote.create','order.request'],
        ARRAY['mixer_grinder','kettle','home'], 400000, 1000000, '2027-03-01 00:00:00+05:30')
      ON CONFLICT (id) DO NOTHING`, [
      demo.agentId, demo.buyerOrgId, demo.buyerId, createHash('sha256').update(agentToken).digest('hex'),
    ]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (process.env.NODE_ENV === 'production') throw new Error('Demo seed is for non-production databases');
  const { ADMIN_DATABASE_URL, DEMO_MERCHANT_PASSWORD, DEMO_BUYER_PASSWORD, DEMO_AGENT_TOKEN } = process.env;
  if (!ADMIN_DATABASE_URL || !DEMO_MERCHANT_PASSWORD || !DEMO_BUYER_PASSWORD || !DEMO_AGENT_TOKEN) {
    throw new Error('Set ADMIN_DATABASE_URL, DEMO_MERCHANT_PASSWORD, DEMO_BUYER_PASSWORD and DEMO_AGENT_TOKEN');
  }
  const pool = new pg.Pool({ connectionString: ADMIN_DATABASE_URL });
  try {
    await seedDemo(pool, DEMO_MERCHANT_PASSWORD, DEMO_BUYER_PASSWORD, DEMO_AGENT_TOKEN);
  } finally {
    await pool.end();
  }
}
