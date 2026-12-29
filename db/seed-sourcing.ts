
import argon2 from 'argon2';
import type { Pool } from 'pg';
import { caseStudyTime } from '../src/clock.js';

const id = (suffix: number) => 'd0000000-0000-4000-8000-' + String(suffix).padStart(12, '0');
export const trimurti = {
  company: id(1), rfq: id(2), requester: id(3), approver: id(4),
  answerBy: '2026-12-17T17:00:00+05:30',
  requiredBy: '2026-12-27T17:00:00+05:30',
  requesterEmail: 'imtiaz@trimurti.example',
  approverEmail: 'shalini@trimurti.example',
  suppliers: [
    { org: id(11), user: id(21), name: 'Prakash Lighting', email: 'supplier@prakash.example', reliability: 96 },
    { org: id(12), user: id(22), name: 'Ujjwal Electricals', email: 'supplier@ujjwal.example', reliability: 88 },
    { org: id(13), user: id(23), name: 'Nova Lumen', email: 'supplier@nova.example', reliability: 92 },
    { org: id(14), user: id(24), name: 'Metro Lighting', email: 'supplier@metro.example', reliability: 90 },
    { org: id(15), user: id(25), name: 'Beacon Electricals', email: 'supplier@beacon.example', reliability: 90 },
  ],
};

export async function seedSourcing(pool: Pool, password: string, now = caseStudyTime()) {
  if (password.length < 12) throw new Error('Supply a sourcing demo password of at least 12 characters');
  const passwordHash = await argon2.hash(password, { type: argon2.argon2id });
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.org',$1,true),set_config('app.now',$2,true)", [trimurti.company,now.toISOString()]);
    await c.query("INSERT INTO organization(id,name) VALUES($1,'Trimurti Warehousing') ON CONFLICT(id) DO NOTHING",
      [trimurti.company]);
    await c.query(`INSERT INTO app_user(id,organization_id,email,full_name,password_hash,roles)
      VALUES ($1,$2,$3,'Imtiaz Khan',$4,ARRAY['requester']),($5,$2,$6,'Shalini Nair',$4,ARRAY['approver'])
      ON CONFLICT(id) DO NOTHING`,
    [trimurti.requester,trimurti.company,trimurti.requesterEmail,passwordHash,trimurti.approver,trimurti.approverEmail]);
    await c.query(`INSERT INTO sourcing_member VALUES ($1,$2,10000000),($1,$3,50000000) ON CONFLICT DO NOTHING`,
      [trimurti.company,trimurti.requester,trimurti.approver]);
    await c.query('INSERT INTO sourcing_budget VALUES ($1,30000000) ON CONFLICT DO NOTHING',[trimurti.company]);
    await c.query('INSERT INTO sourcing_po_counter VALUES ($1,93) ON CONFLICT DO NOTHING',[trimurti.company]);
    for (const supplier of trimurti.suppliers) {
      await c.query('INSERT INTO organization(id,name,reliability_score) VALUES($1,$2,$3) ON CONFLICT(id) DO NOTHING',
        [supplier.org,supplier.name,supplier.reliability]);
      await c.query(`INSERT INTO app_user(id,organization_id,email,full_name,password_hash,roles)
        VALUES($1,$2,$3,$4,$5,ARRAY['supplier']) ON CONFLICT(id) DO NOTHING`,
      [supplier.user,supplier.org,supplier.email,supplier.name,passwordHash]);
    }

    const inserted = await c.query(`INSERT INTO rfq
      (id,organization_id,requester_id,reference,title,created_at,answer_by,required_by,price_weight,speed_weight,reliability_weight)
      VALUES($1,$2,$3,'RFQ-2026-031','500 LED battens',$4,$5,$6,50,25,25) ON CONFLICT (id) DO NOTHING`,
    [trimurti.rfq,trimurti.company,trimurti.requester,now,trimurti.answerBy,trimurti.requiredBy]);
    if (inserted.rowCount) {
      await c.query(`INSERT INTO rfq_line VALUES($1,$2,'led-batten-20w-4ft',500,
        '[{"name":"Type","value":"LED batten"},{"name":"Power","value":"20 W"},{"name":"Length","value":"4 feet"}]')`,
      [trimurti.company,trimurti.rfq]);
      await c.query(`INSERT INTO rfq_delivery(organization_id,rfq_id,destination,quantity)
        VALUES ($1,$2,'Warehouse 1',200),($1,$2,'Warehouse 2',200),($1,$2,'Warehouse 3',100)`,
      [trimurti.company,trimurti.rfq]);
      const { rows: [{ sent }] } = await c.query('SELECT sourcing_send($1,$2) AS sent',
        [trimurti.rfq,trimurti.suppliers.map(s => s.org)]);
      if (!sent) throw new Error('Trimurti seed requires a clock at least 24 hours before the answer deadline');
    }
    await c.query('COMMIT');
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}
