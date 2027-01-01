import { createHash } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { checkAgentToken, ownedProfile, type Agent, type AgentIdentity } from './agent-profile.js';
import { CommerceError } from './catalogue.js';
import { searchInput, searchOffers } from './offer-search.js';
import { recordSearch } from './search-history.js';
import { approvalStatus, createQuote, quoteInput, quoteSummary, requestApproval } from './checkout.js';

const scopes = { search_offers: 'catalogue.read', create_quote: 'quote.create', request_approval: 'order.request',
  get_approval_status: 'order.request', get_order_status: 'order.request' } as const;
type Tool = keyof typeof scopes;
const envelope = z.object({
  request_id: z.string().min(1).max(128),
  purpose: z.string().min(1).max(200),
  arguments: z.unknown(),
}).strict();
const approvalInput = z.object({ quote_id: z.uuid() }).strict();

interface Outcome {
  status: number;
  body: unknown;
  code?: string;
}

function parse<T>(schema: z.ZodType<T>, raw: unknown) {
  const result = schema.safeParse(raw);
  if (!result.success) throw new CommerceError(400, 'BAD_REQUEST', 'Invalid agent tool input.');
  return result.data;
}

function fingerprint(value: string) {
  return createHash('sha256').update(value).digest('hex');
}

function errorResponse(error: CommerceError, trace: string): Outcome {
  return { status: error.status, code: error.code,
    body: { error: { code: error.code, message: error.message, fields: [], request_id: trace } } };
}

function prepareTool(tool: Tool, client: pg.PoolClient, profile: Agent, input: z.infer<typeof envelope>, time: Date, trace: string) {
  if (tool === 'search_offers') {
    const filter = input.arguments as { category?: unknown } | undefined;
    if (typeof filter?.category === 'string' && !profile.categories.includes(filter.category)) {
      throw new CommerceError(403, 'CATEGORY_NOT_ALLOWED', 'This agent cannot search that category.');
    }
    const args = parse(searchInput, input.arguments);
    return { args, run: async (): Promise<Outcome> => {
      const results = await searchOffers(client, args, time, profile.categories);
      const {q,deliver_to,...loggedFilters}=args;
      await recordSearch(client, profile.organization_id, loggedFilters, results, time);
      const { offers: hits } = results;
      // Merchant-entered text may contain contact details. Only structured catalogue data can cross the agent boundary.
      const offers = hits.map(({ offer_id, category, power_w, landed_paise, arrival_date, stock_status, stock_message, freshness_value, score }) =>
        ({ offer_id, category, power_w, landed_paise, arrival_date, stock_status, stock_message, freshness_value, score }));
      return { status: 200, body: { offers } };
    } };
  }
  if (tool === 'create_quote') {
    const args = parse(quoteInput, input.arguments);
    return { args, run: async (): Promise<Outcome> => {
      const result = await createQuote(client, profile, args, `agent:${profile.id}:${input.request_id}`, time, trace, profile);
      return { status: result.created ? 201 : 200, body: quoteSummary(result.quote) };
    } };
  }
  if (tool === 'get_order_status') {
    const args = parse(z.object({ order_id: z.uuid() }).strict(),input.arguments);
    return { args,run:async ():Promise<Outcome> => {
      const { rows:[order] }=await client.query(`SELECT id AS order_id,status,arrival_date::text FROM customer_order
        WHERE id=$1 AND organization_id=$2 AND buyer_id=$3 AND agent_id=$4`,
      [args.order_id,profile.organization_id,profile.buyer_id,profile.id]);
      if (!order) throw new CommerceError(404,'NOT_FOUND','Order not found.');
      return {status:200,body:order};
    } };
  }
  const args = parse(approvalInput, input.arguments);
  return { args, run: async (): Promise<Outcome> =>
    ({ status: 200, body: tool === 'get_approval_status' ? await approvalStatus(client, profile, args.quote_id, time) :
      await requestApproval(client, profile, args.quote_id, time, trace) }) };
}

export async function runAgentCall(client: pg.PoolClient, identity: AgentIdentity, rawTool: string, rawInput: unknown,
  now: () => Date, trace: string) {
  const profile = await ownedProfile(client, identity, identity.id, true);
  const time = now();
  await checkAgentToken(client, profile, identity.token_id, time);
  const tool = Object.hasOwn(scopes, rawTool) ? rawTool as Tool : null;
  const { rows: [{ count }] } = await client.query<{ count: number }>(`SELECT count(*)::int AS count FROM agent_call
    WHERE organization_id=$1 AND profile_id=$2 AND admitted AND started_at>$3::timestamptz-interval '1 minute'`,
    [profile.organization_id, profile.id, time]);
  const admitted = count < 60;
  let result: Outcome;
  let key: string | null = null;
  let signature: string | null = null;
  let canonical = false;
  if (!admitted) {
    result = errorResponse(new CommerceError(429, 'AGENT_RATE_LIMIT', 'This agent has reached its per-minute call limit.'), trace);
  } else {
    await client.query('SAVEPOINT agent_tool');
    try {
      if (!tool) throw new CommerceError(404, 'NOT_FOUND', 'Agent tool not found.');
      const input = parse(envelope, rawInput);
      key = fingerprint(input.request_id);
      if (!profile.scopes.includes(scopes[tool])) throw new CommerceError(403, 'SCOPE_MISSING', 'The agent profile lacks this scope.');
      const intent = prepareTool(tool, client, profile, input, time, trace);
      signature = fingerprint(JSON.stringify([tool, input.purpose, intent.args]));
      const { rows: [prior] } = await client.query(`SELECT fingerprint,profile_version,status,response FROM agent_call
        WHERE organization_id=$1 AND profile_id=$2 AND request_key=$3 AND canonical`, [profile.organization_id, profile.id, key]);
      if (prior) {
        if (prior.fingerprint !== signature || prior.profile_version !== profile.version) {
          throw new CommerceError(409, 'IDEMPOTENCY_CONFLICT', 'This request ID was used with different inputs or permissions.');
        }
        result = { status: prior.status, body: prior.response, code: 'REPLAY' };
      } else {
        result = await intent.run();
        canonical = true;
      }
      await client.query('RELEASE SAVEPOINT agent_tool');
    } catch (error) {
      await client.query('ROLLBACK TO SAVEPOINT agent_tool');
      await client.query('RELEASE SAVEPOINT agent_tool');
      canonical = false;
      if (!(error instanceof CommerceError)) console.error(trace, error instanceof Error ? error.name : 'AgentToolError');
      result = errorResponse(error instanceof CommerceError ? error :
        new CommerceError(500, 'ERROR', 'The agent tool could not be completed.'), trace);
    }
  }
  await client.query(`INSERT INTO agent_call (organization_id,profile_id,profile_version,trace_id,tool,started_at,
      request_key,fingerprint,admitted,canonical,status,outcome_code,response)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [
    profile.organization_id, profile.id, profile.version, trace, tool ?? 'unknown', time, key, signature, admitted, canonical,
    result.status, result.code ?? null, canonical ? result.body : null,
  ]);
  return result;
}
