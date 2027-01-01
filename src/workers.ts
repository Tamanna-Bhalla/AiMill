import type { Pool } from 'pg';
import type { Clock } from './clock.js';
import { fetchRemoteFeed } from './feed-remote.js';
import { startFulfilmentWorker } from './fulfilment.js';
import { startFeedWorker } from './merchant-feed.js';
import { startQuoteExpiry } from './quote-expiry.js';

export function startWorkers(pool: Pool, now: Clock, keepAlive = false) {
  startQuoteExpiry(pool,now,keepAlive);
  startFulfilmentWorker(pool,now,keepAlive);
  startFeedWorker(pool,now,fetchRemoteFeed,keepAlive);
}
