import pg from 'pg';
import { createApp } from './app.js';
import { startQuoteExpiry } from './quote-expiry.js';
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const { DEMO_CLOCK_START, SIMULATED_PAYMENT_SECRET } = process.env;
const started = DEMO_CLOCK_START ? Date.parse(DEMO_CLOCK_START) : undefined;
const realStart = Date.now();
if (started !== undefined && (!Number.isFinite(started) || process.env.NODE_ENV === 'production')) {
  throw new Error('DEMO_CLOCK_START is only supported with an ISO timestamp outside production');
}
if (SIMULATED_PAYMENT_SECRET && SIMULATED_PAYMENT_SECRET.length < 32) {
  throw new Error('SIMULATED_PAYMENT_SECRET must contain at least 32 characters');
}
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const now = started === undefined ? () => new Date() : () => new Date(started + Date.now() - realStart);
createApp(pool, {
  now,
  paymentSecret: SIMULATED_PAYMENT_SECRET,
  deliverLimitCode: process.env.NODE_ENV !== 'production' && process.env.DEMO_LIMIT_CODES === '1' ?
    (_buyer, code) => { console.log('ShopSherpa demo limit code:', code); } : undefined,
}).listen(Number(process.env.PORT ?? 3000), () => startQuoteExpiry(pool, now));
