import pg from 'pg';
import { createApp } from './app.js';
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
createApp(new pg.Pool({ connectionString: process.env.DATABASE_URL }), {
  now: started === undefined ? undefined : () => new Date(started + Date.now() - realStart),
  paymentSecret: SIMULATED_PAYMENT_SECRET,
}).listen(Number(process.env.PORT ?? 3000));
