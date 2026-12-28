import type pg from 'pg';
import { z } from 'zod';
import type { Buyer } from './agent-profile.js';
import { CommerceError } from './catalogue.js';

export const addressInput = z.object({
  label: z.string().trim().min(1).max(60),
  line1: z.string().trim().min(1).max(250),
  pin: z.string().regex(/^[1-9]\d{5}$/),
}).strict();

const fields = 'id,label,line1,pin::text';

export async function listAddresses(client: pg.PoolClient, buyer: Buyer) {
  const { rows } = await client.query(`SELECT ${fields} FROM buyer_address WHERE buyer_id=$1 ORDER BY label,id`, [buyer.buyer_id]);
  return rows;
}

export async function addAddress(client: pg.PoolClient, buyer: Buyer, input: z.infer<typeof addressInput>) {
  const { rows: [address] } = await client.query(`INSERT INTO buyer_address (organization_id,buyer_id,label,line1,pin)
    VALUES ($1,$2,$3,$4,$5) RETURNING ${fields}`, [buyer.organization_id, buyer.buyer_id, input.label, input.line1, input.pin]);
  return address;
}

export async function requireAddress(client: pg.PoolClient, buyer: Buyer, id: string, pin: number) {
  const { rows: [address] } = await client.query<{ pin: number }>('SELECT pin FROM buyer_address WHERE id=$1 AND buyer_id=$2',
    [id, buyer.buyer_id]);
  if (!address) throw new CommerceError(404, 'ADDRESS_NOT_FOUND', 'Choose a saved delivery address.');
  if (address.pin !== pin) throw new CommerceError(422, 'ADDRESS_PIN_MISMATCH', 'The address PIN must match the quote.');
}
