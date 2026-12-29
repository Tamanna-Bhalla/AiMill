import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import argon2 from 'argon2';
import pg from 'pg';
import { caseStudyTime } from '../src/clock.js';
import { seedSourcing } from './seed-sourcing.js';

export const demo = {
  merchantOrgId: 'c0000000-0000-4000-8000-000000000001',
  buyerOrgId: 'c0000000-0000-4000-8000-000000000002',
  merchantId: 'c0000000-0000-4000-8000-000000000003',
  buyerId: 'c0000000-0000-4000-8000-000000000004',
  agentId: 'c0000000-0000-4000-8000-000000000005',
  addressId: 'c0000000-0000-4000-8000-000000000006',
  merchantEmail: 'ashok@sahyadri.example',
  buyerEmail: 'neha@buyer.example',
  operatorEmail: 'operator@shopsherpa.example',
};

export async function seedDemo(pool: pg.Pool, merchantPassword: string, buyerPassword: string, agentToken: string, now = caseStudyTime()) {
  if (merchantPassword.length < 12 || buyerPassword.length < 12 || merchantPassword === buyerPassword ||
      !/^[a-zA-Z0-9._~-]{32,256}$/.test(agentToken)) {
    throw new Error('Supply distinct demo passwords of at least 12 characters and a token of at least 32 characters');
  }
  const [merchantHash, buyerHash] = await Promise.all([merchantPassword, buyerPassword].map(
    password => argon2.hash(password, { type: argon2.argon2id })));
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.now',$1,true)", [now.toISOString()]);
    await client.query(`INSERT INTO organization (id, name, reliability_score) VALUES ($1, 'Sahyadri Home Store',86), ($2, 'Neha Kapoor',100)
      ON CONFLICT (id) DO NOTHING`, [demo.merchantOrgId, demo.buyerOrgId]);
    await client.query(`INSERT INTO app_user (id, organization_id, email, full_name, password_hash, roles)
      VALUES ($1, $2, $3, 'Ashok Deshpande', $4, ARRAY['merchant_owner']),
        ($5, $6, $7, 'Neha Kapoor', $8, ARRAY['consumer'])
      ON CONFLICT (id) DO NOTHING`, [
      demo.merchantId, demo.merchantOrgId, demo.merchantEmail, merchantHash,
      demo.buyerId, demo.buyerOrgId, demo.buyerEmail, buyerHash,
    ]);
    await client.query(`INSERT INTO agent_profile
        (id, organization_id, buyer_id, name, scopes, categories, order_limit_paise, month_limit_paise, expires_at)
      VALUES ($1, $2, $3, 'Mitra', ARRAY['catalogue.read','quote.create','order.request'],
        ARRAY['mixer_grinder','kettle','home'], 400000, 1000000, '2027-03-01 00:00:00+05:30')
      ON CONFLICT (id) DO NOTHING`, [
      demo.agentId, demo.buyerOrgId, demo.buyerId,
    ]);
    await client.query(`INSERT INTO buyer_address(id,organization_id,buyer_id,label,line1,pin)
      VALUES ($1,$2,$3,'Home','Demo delivery address, Pune',411038) ON CONFLICT (id) DO NOTHING`,
      [demo.addressId, demo.buyerOrgId, demo.buyerId]);
    await client.query(`INSERT INTO agent_token (organization_id,profile_id,token_hash,issued_at,expires_at)
      SELECT p.organization_id,p.id,$2,$3,least(p.expires_at,$3::timestamptz+interval '30 minutes')
      FROM agent_profile p WHERE p.id=$1 AND p.revoked_at IS NULL AND p.expires_at>$3 AND NOT EXISTS (
        SELECT 1 FROM agent_token t WHERE t.profile_id=p.id AND t.revoked_at IS NULL AND t.expires_at>$3
      ) ON CONFLICT (token_hash) DO NOTHING`, [demo.agentId, createHash('sha256').update(agentToken).digest('hex'), now]);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function seedDemoOperator(pool: pg.Pool, password: string) {
  if (password.length<12) throw new Error('Supply a demo operator password of at least 12 characters');
  const organizationId='c0000000-0000-4000-8000-000000000007';
  const userId='c0000000-0000-4000-8000-000000000008';
  const hash=await argon2.hash(password,{type:argon2.argon2id});
  await pool.query(`WITH created AS (
      INSERT INTO organization(id,name) VALUES ($1,'Demo operations') ON CONFLICT(id) DO NOTHING RETURNING id
    ), operator_org AS (SELECT id FROM created UNION ALL SELECT id FROM organization WHERE id=$1)
    INSERT INTO app_user(id,organization_id,email,full_name,password_hash,roles)
    SELECT $2,id,$3,'Demo operator',$4,ARRAY['operator'] FROM operator_org
    ON CONFLICT(id) DO NOTHING`,[organizationId,userId,demo.operatorEmail,hash]);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  if (process.env.NODE_ENV === 'production') throw new Error('Demo seed is for non-production databases');
  const { ADMIN_DATABASE_URL, DEMO_MERCHANT_PASSWORD, DEMO_BUYER_PASSWORD, DEMO_AGENT_TOKEN } = process.env;
  if (!ADMIN_DATABASE_URL || !DEMO_MERCHANT_PASSWORD || !DEMO_BUYER_PASSWORD || !DEMO_AGENT_TOKEN) {
    throw new Error('Set ADMIN_DATABASE_URL, DEMO_MERCHANT_PASSWORD, DEMO_BUYER_PASSWORD and DEMO_AGENT_TOKEN');
  }
  const pool = new pg.Pool({ connectionString: ADMIN_DATABASE_URL });
  try {
    await seedDemo(pool, DEMO_MERCHANT_PASSWORD, DEMO_BUYER_PASSWORD, DEMO_AGENT_TOKEN,
      caseStudyTime(process.env.DEMO_CLOCK_START || undefined));
    if (process.env.DEMO_OPERATOR_PASSWORD) await seedDemoOperator(pool,process.env.DEMO_OPERATOR_PASSWORD);
    if (process.env.DEMO_SOURCING_PASSWORD) await seedSourcing(pool, process.env.DEMO_SOURCING_PASSWORD);
  } finally {
    await pool.end();
  }
}
