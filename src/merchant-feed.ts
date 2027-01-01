import { createHash } from 'node:crypto';
import type pg from 'pg';
import { z } from 'zod';
import { CommerceError } from './catalogue.js';
import { defaultPins, FEED_MAX_BYTES, mappingInput, suggestFeedColumns } from './feed-format.js';
import { feedFormats, readFeedTable, type FeedFormat } from './feed-documents.js';
import { importFeedFile, saveFeedRun, type ColumnMapping, type FeedMode, type FeedReport } from './feed-import.js';
import { feedUrl, type FetchFeed } from './feed-remote.js';
import type { Clock } from './clock.js';
import { tenantTransactions } from './database.js';

const fileInput = z.base64().max(Math.ceil(FEED_MAX_BYTES / 3) * 4);
const schedule = z.number().int().min(5).max(10080);
export const setupFeedInput = z.object({
  name: z.string().trim().min(1).max(100),
  mode: z.enum(['full','delta']).default('full'),
  format: z.enum(feedFormats).default('csv'),
  file: fileInput.optional(),
  url: z.string().trim().min(1).max(2048).optional(),
  default_pin_codes: defaultPins.optional(),
  schedule_minutes: schedule.default(240),
}).strict().refine(input => input.file || input.url, 'Upload a sample file or enter a feed URL.');
export const testFeedInput = z.object({ mapping: mappingInput }).strict();
export const activateFeedInput = z.object({ schedule_minutes: schedule.optional() }).strict();
export const runFeedInput = z.object({ file: fileInput.optional() }).strict();

interface Feed {
  id: string;
  name: string;
  mode: FeedMode;
  format: FeedFormat;
  sample: Buffer;
  remote_url: string | null;
  default_pin_codes: string | null;
  mapping: ColumnMapping | null;
  tested: boolean;
  status: 'active' | 'paused' | 'draft';
  retry_count: number;
  schedule_minutes: number;
  next_run_at: Date | null;
  last_checked_at: Date | null;
}

const summaryFields = `id,name,mode,format,status,schedule_minutes,retry_count,next_run_at,last_checked_at,tested,
  remote_url IS NOT NULL AS remote`;
const retryMinutes = [5, 15, 45];

function fileBytes(file: string) {
  const bytes = Buffer.from(file, 'base64');
  if (bytes.length > FEED_MAX_BYTES) throw new CommerceError(413, 'FEED_TOO_LARGE', 'Feed files are limited to 10 MB.');
  return bytes;
}

async function inspect(feed: Feed) {
  return suggestFeedColumns((await readFeedTable(feed.sample, feed.format)).heads, feed.default_pin_codes);
}

async function getFeed(client: pg.PoolClient, id: string, locking = '') {
  const { rows: [feed] } = await client.query<Feed>('SELECT * FROM merchant_feed WHERE id=$1 ' + locking, [id]);
  if (!feed) throw new CommerceError(404, 'FEED_NOT_FOUND', 'Feed not found.');
  return feed;
}

export async function listFeeds(client: pg.PoolClient) {
  const { rows } = await client.query('SELECT ' + summaryFields + ' FROM merchant_feed ORDER BY created_at DESC,id LIMIT 100');
  return rows;
}

export async function feedDetails(client: pg.PoolClient, id: string) {
  const feed = await getFeed(client, id);
  const columns = await inspect(feed);
  return { ...columns, mapping: feed.mapping ?? columns.mapping,
    id: feed.id, mode: feed.mode, tested: feed.tested, status: feed.status, schedule_minutes: feed.schedule_minutes };
}

export async function createFeed(client: pg.PoolClient, org: string, input: z.infer<typeof setupFeedInput>,
  time: Date, download: FetchFeed) {
  const remote = input.url ? feedUrl(input.url) : null;
  const sample = input.file ? fileBytes(input.file) : remote ? await download(remote) : Buffer.alloc(0);
  const suggested = suggestFeedColumns((await readFeedTable(sample, input.format)).heads, input.default_pin_codes ?? null);
  const { rows: [feed] } = await client.query(`INSERT INTO merchant_feed(organization_id,name,mode,sample,remote_url,
    default_pin_codes,schedule_minutes,created_at,format) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${summaryFields}`, [
    org, input.name, input.mode, sample, remote?.toString() ?? null, input.default_pin_codes ?? null, input.schedule_minutes, time, input.format,
  ]);
  return { ...feed, ...suggested };
}

export const runFilters = z.object({ feed: z.uuid().optional(), since: z.iso.date().optional(), errors: z.literal('true').optional() }).strict();

export async function listFeedRuns(client: pg.PoolClient, filter: z.infer<typeof runFilters>) {
  const { rows } = await client.query(`SELECT r.id,r.source_key,f.name AS feed_name,r.result-'rejected' AS report,r.status,r.checked_at,
    coalesce(jsonb_array_length(r.result->'rejected'),0) AS rejected,
    (SELECT coalesce(jsonb_agg(grouped ORDER BY grouped.count DESC,grouped.reason), '[]'::jsonb) FROM (
      SELECT reason,count(*)::int AS count FROM jsonb_to_recordset(r.result->'rejected') AS e(reason text) GROUP BY reason
    ) grouped) AS reasons
    FROM feed_run r LEFT JOIN merchant_feed f ON f.id::text=r.source_key AND f.organization_id=r.organization_id
    WHERE ($1::text IS NULL OR r.source_key=$1) AND ($2::timestamptz IS NULL OR r.checked_at >= $2)
      AND (NOT $3 OR r.status IN ('stopped','failed') OR jsonb_array_length(r.result->'rejected')>0)
    ORDER BY r.run_number DESC LIMIT 30`, [filter.feed ?? null, filter.since ? filter.since + 'T00:00:00+05:30' : null, Boolean(filter.errors)]);
  return rows;
}

export async function listPriceHolds(client: pg.PoolClient) {
  const { rows } = await client.query(`SELECT h.id,h.sku,h.base_price_paise,(h.candidate->>'price_paise')::int AS proposed_paise
    FROM feed_price_hold h JOIN offer o ON (o.organization_id,o.sku)=(h.organization_id,h.sku)
    JOIN feed_run r ON r.id=h.run_id
    WHERE h.confirmed_at IS NULL AND o.price_paise=h.base_price_paise
      AND o.stock_as_of<(h.candidate->>'updated_at')::timestamptz
    ORDER BY r.run_number DESC,h.id LIMIT 30`);
  return rows;
}

export async function testFeed(client: pg.PoolClient, org: string, id: string, mapping: ColumnMapping, time: Date) {
  const feed = await getFeed(client, id, 'FOR UPDATE');
  if (feed.status !== 'draft') throw new CommerceError(409, 'FEED_ALREADY_CONFIGURED', 'Create a draft to test a different mapping.');
  const report = await importFeedFile(client, org, feed.sample, { mode: feed.mode, preview: true, mapping, confirmedMapping: true,
    fallbackPins: feed.default_pin_codes, source: id, format: feed.format }, time);
  await client.query('UPDATE merchant_feed SET mapping=$1,tested=$2 WHERE id=$3', [mapping, report.accepted > 0, id]);
  return report;
}

async function executeFeed(client: pg.PoolClient, org: string, feed: Feed, now: Clock, download: FetchFeed) {
  let report: FeedReport;
  let retryCount = 0;
  let delay = feed.schedule_minutes;
  try {
    let raw = feed.sample;
    if (feed.remote_url) {
      try { raw = await download(feedUrl(feed.remote_url)); }
      catch (error) {
        if (error instanceof CommerceError) throw error;
        throw new CommerceError(503, 'FEED_UNREACHABLE', 'The feed URL could not be reached.');
      }
    }
    report = await importFeedFile(client, org, raw, { mode: feed.mode, preview: false,
      mapping: feed.mapping!, source: feed.id, confirmedMapping: true, fallbackPins: feed.default_pin_codes, format: feed.format }, now());
  } catch (error) {
    if (!(error instanceof CommerceError)) throw error;
    if (error.code === 'FEED_UNREACHABLE' && feed.retry_count < retryMinutes.length) {
      delay = retryMinutes[feed.retry_count];
      retryCount = feed.retry_count + 1;
    }
    const failed: FeedReport = { row_count: 0, accepted: 0, updated: 0, ignored_older: 0, held: 0, rejected: [],
      preview: false, status: 'failed', code: error.code, message: error.message };
    report = await saveFeedRun(client, org, feed.id, feed.mode, createHash('sha256').update(error.code).digest('hex'),
      failed, now(), null, undefined, feed.format);
  }
  const checked = now();
  const next_run_at = new Date(checked.getTime() + delay * 60000);
  await client.query('UPDATE merchant_feed SET last_checked_at=$1,next_run_at=$2,retry_count=$3 WHERE id=$4',
    [checked, next_run_at, retryCount, feed.id]);
  return { report, next_run_at, retry_count: retryCount };
}

export async function activateFeed(client: pg.PoolClient, org: string, id: string, minutes: number | undefined, now: Clock, download: FetchFeed) {
  const feed = await getFeed(client, id, 'FOR UPDATE');
  if (!feed.tested || !feed.mapping) throw new CommerceError(409, 'FEED_TEST_REQUIRED', 'Test the mapping before activating the feed.');
  const scheduleMinutes = minutes ?? feed.schedule_minutes;
  await client.query("UPDATE merchant_feed SET status='active',schedule_minutes=$1,retry_count=0 WHERE id=$2", [scheduleMinutes, id]);
  const result = await executeFeed(client, org, { ...feed, schedule_minutes: scheduleMinutes, retry_count: 0 }, now, download);
  if (result.report.code === 'MERCHANT_INACTIVE') {
    throw new CommerceError(409, result.report.code, result.report.message ?? 'Get the storefront approved before activating the feed.');
  }
  return result;
}

export async function pauseFeed(client: pg.PoolClient, id: string) {
  const feed = await getFeed(client, id, 'FOR UPDATE');
  if (feed.status === 'draft') throw new CommerceError(409, 'FEED_NOT_ACTIVE', 'Activate this feed before pausing it.');
  await client.query("UPDATE merchant_feed SET status='paused',next_run_at=NULL,retry_count=0 WHERE id=$1", [id]);
}

export async function runFeedNow(client: pg.PoolClient, org: string, id: string, file: string | undefined, now: Clock, download: FetchFeed) {
  const feed = await getFeed(client, id, 'FOR UPDATE');
  if (feed.status !== 'active') throw new CommerceError(409, 'FEED_NOT_ACTIVE', 'Activate or resume the feed first.');
  if (!file) return executeFeed(client, org, feed, now, download);
  if (feed.remote_url) throw new CommerceError(409, 'FEED_REMOTE_SOURCE', 'This feed uses its configured URL.');
  const next = fileBytes(file);
  const result = await executeFeed(client, org, { ...feed, sample: next }, now, download);
  if (result.report.status === 'published' && !result.report.duplicate) {
    await client.query('UPDATE merchant_feed SET sample=$1 WHERE id=$2', [next,id]);
  }
  return result;
}

export async function runDueFeeds(pool: pg.Pool, now: Clock, download: FetchFeed) {
  const { rows } = await pool.query<{ id: string; organization_id: string }>('SELECT * FROM due_merchant_feeds($1)', [now()]);
  const tenant = tenantTransactions(pool, now);
  for (const candidate of rows) {
    await tenant(candidate.organization_id, async client => {
      const { rows: [feed] } = await client.query<Feed>(`SELECT * FROM merchant_feed WHERE id=$1 AND status='active'
        AND next_run_at<=$2 FOR UPDATE SKIP LOCKED`, [candidate.id, now()]);
      if (feed) await executeFeed(client, candidate.organization_id, feed, now, download);
    });
  }
}

export function startFeedWorker(pool: pg.Pool, now: Clock, download: FetchFeed, keepAlive = false) {
  async function tick() {
    try { await runDueFeeds(pool, now, download); }
    catch (error) { console.error('Merchant feed worker', error instanceof Error ? error.name : 'Error'); }
    finally {
      const timer=setTimeout(() => void tick(),5000);
      if (!keepAlive) timer.unref();
    }
  }
  void tick();
}
