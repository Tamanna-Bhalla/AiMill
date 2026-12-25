import { randomUUID } from 'node:crypto';
import { z } from 'zod';

const token = process.env.DEMO_AGENT_TOKEN;
if (!token) throw new Error('DEMO_AGENT_TOKEN is required');
const base = new URL(process.env.SHOPSHERPA_URL ?? 'http://localhost:5173');

async function call(tool: string, args: unknown) {
  const response = await fetch(new URL('/agent/v1/tools/' + tool, base), {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify({ request_id: randomUUID(), purpose: 'Find a 750 W mixer under ₹4,000 for Neha', arguments: args }),
  });
  const payload: unknown = await response.json();
  if (!response.ok) throw new Error(z.object({ error: z.object({ message: z.string() }) }).parse(payload).error.message);
  return payload;
}

const results = z.object({ offers: z.array(z.object({ offer_id: z.uuid(), title: z.string() })) }).parse(await call('search_offers',
  { category: 'mixer_grinder', power_w: 750, max_landed_paise: 400000, deliver_to: '411038', deliver_by: '2026-12-19' }));
const offer = results.offers[0];
if (!offer) throw new Error('No eligible mixer. Publish the Sahyadri stock CSV using the case-study clock.');
const quote = z.object({ quote_id: z.uuid() }).parse(await call('create_quote', { offer_id: offer.offer_id, deliver_to: '411038' }));
const approval = z.object({ approval_url: z.string().startsWith('/approve/') }).parse(
  await call('request_approval', { quote_id: quote.quote_id }));
console.log(new URL(approval.approval_url, base).toString());
