import { z } from 'zod';
import { BUYER_FILTERS_PROMPT, BUYER_FILTERS_PROMPT_VERSION } from './buyer-filters-prompt.js';
import { modelReply, scanBuyerQuery, type QueryFilters } from './buyer-query.js';

const responseSchema = z.toJSONSchema(modelReply);
const task = 'buyer_search_filters';
export const SIMPLE_SEARCH_NOTE = 'We are using simple word search at the moment';

export interface ModelRequest {
  task: typeof task;
  prompt_version: string;
  prompt: string;
  schema: typeof responseSchema;
  input: {
    query: string;
    today: string;
    fixed_filters: Readonly<QueryFilters>;
    remaining_words: readonly string[];
  };
  repair?: readonly string[];
}

export interface BuyerModelProvider {
  extract(request: ModelRequest, signal: AbortSignal): Promise<unknown>;
}

export interface BuyerModelCall {
  task: typeof task;
  prompt_version: string;
  result: 'valid' | 'invalid' | 'unavailable' | 'timeout';
  latency_ms: number;
  validation: { ok: boolean; issues: string[] };
}

const clarifications = {
  category: { question: 'What are you shopping for?', choices: [
    { label: 'Mixer grinders', filters: { category: 'mixer_grinder' as const } },
    { label: 'Kettles', filters: { category: 'kettle' as const } },
    { label: 'Home appliances', filters: { category: 'home' as const } },
  ] },
  power_w: { question: 'What power do you want?', choices: [
    { label: '500 W', filters: { power_w: 500 } },
    { label: '750 W', filters: { power_w: 750 } },
  ] },
  deliver_to: { question: 'What is the delivery PIN?', choices: [] },
};

export const mockBuyerModel: BuyerModelProvider = {
  async extract({ input }) {
    const words = input.remaining_words;
    if (!input.fixed_filters.category) {
      if (words.some(word => ['blender','mixie','liquidiser'].includes(word))) return { category: 'mixer_grinder' };
      if (words.includes('boiler') || (words.includes('electric') && words.includes('pot'))) return { category: 'kettle' };
      if (words.includes('appliance')) return { clarify: 'category' };
    }
    if (input.fixed_filters.category === 'mixer_grinder' && !input.fixed_filters.power_w) {
      const wattage = words.find(word => /^(?:500|550|600|650|750|1000)$/.test(word));
      if (wattage) return { power_w: Number(wattage) };
    }
    return {};
  },
};

export function httpBuyerModel(endpoint: URL, token?: string, send: typeof fetch = fetch): BuyerModelProvider {
  return {
    async extract(request, signal) {
      const response = await send(endpoint, {
        method: 'POST', signal, redirect: 'error',
        headers: { 'content-type': 'application/json', ...(token && { authorization: 'Bearer ' + token }) },
        body: JSON.stringify(request),
      });
      if (!response.ok || !response.body) throw new Error('Buyer model unavailable');
      const reader = response.body.getReader();
      const pieces: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 16384) {
            await reader.cancel();
            return null;
          }
          pieces.push(value);
        }
        return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(pieces));
      } finally {
        reader.releaseLock();
      }
    },
  };
}

export function configuredBuyerModel(env: NodeJS.ProcessEnv): BuyerModelProvider {
  const mode = env.BUYER_MODEL_PROVIDER || 'mock';
  if (mode === 'mock') return mockBuyerModel;
  if (mode === 'off') return { async extract() { throw new Error('Buyer model unavailable'); } };
  if (mode !== 'http' || !env.BUYER_MODEL_URL) throw new Error('Set BUYER_MODEL_PROVIDER=http and BUYER_MODEL_URL to use an HTTP provider.');
  const url = new URL(env.BUYER_MODEL_URL);
  if (!['http:','https:'].includes(url.protocol) || (env.NODE_ENV === 'production' && url.protocol !== 'https:') ||
      url.username || url.password || url.hash) {
    throw new Error('BUYER_MODEL_URL must be an HTTP(S) endpoint without embedded credentials.');
  }
  return httpBuyerModel(url, env.BUYER_MODEL_TOKEN);
}

function extractUntilAbort(provider: BuyerModelProvider, request: ModelRequest, signal: AbortSignal) {
  return new Promise<unknown>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) return abort();
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve().then(() => {
      if (signal.aborted) throw signal.reason;
      return provider.extract(request, signal);
    }).then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

function decode(reply: unknown) {
  if (typeof reply !== 'string') return reply;
  try { return JSON.parse(reply) as unknown; } catch { return null; }
}

function result(filters: QueryFilters, calls: BuyerModelCall[], note: string | null = null,
  clarification: typeof clarifications[keyof typeof clarifications] | null = null) {
  return { filters, calls, note, clarification };
}

export async function interpretBuyerQuery(query: string, now: Date, defaultPin: string | undefined, provider: BuyerModelProvider,
  timeoutMilliseconds = 3000) {
  const { today, filters, remaining, fallback } = scanBuyerQuery(query, now, defaultPin);
  const calls: BuyerModelCall[] = [];
  if (!remaining.length) return result(filters, calls);
  const request: ModelRequest = {
    task, prompt_version: BUYER_FILTERS_PROMPT_VERSION, prompt: BUYER_FILTERS_PROMPT, schema: responseSchema,
    input: { query, today, fixed_filters: { ...filters }, remaining_words: remaining },
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Buyer model timeout')), timeoutMilliseconds);
  const log = (started: number, outcome: BuyerModelCall['result'], issues: string[] = []) => calls.push({
    task, prompt_version: BUYER_FILTERS_PROMPT_VERSION, result: outcome,
    latency_ms: Math.round(performance.now() - started), validation: { ok: outcome === 'valid', issues },
  });
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const started = performance.now();
      try {
        const raw = await extractUntilAbort(provider, request, controller.signal);
        const parsed = modelReply.safeParse(decode(raw));
        if (parsed.success) {
          log(started, 'valid');
          const { clarify, ...suggested } = parsed.data;
          const criteria = { ...suggested, ...filters };
          if (!criteria.category && !Object.keys(suggested).length) criteria.q = remaining.join(' ').slice(0,150);
          return result(criteria, calls, null, clarify && criteria[clarify] === undefined ? clarifications[clarify] : null);
        }
        const issues = [...new Set(parsed.error.issues.map(issue => issue.code))];
        log(started, 'invalid', issues);
        request.repair = issues;
      } catch {
        log(started, controller.signal.aborted ? 'timeout' : 'unavailable');
        return result({ ...filters, q: fallback }, calls, SIMPLE_SEARCH_NOTE);
      }
      if (controller.signal.aborted) break;
    }
    return result({ ...filters, q: fallback }, calls, SIMPLE_SEARCH_NOTE);
  } finally {
    clearTimeout(timer);
  }
}
