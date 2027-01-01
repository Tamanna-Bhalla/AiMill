import pg from 'pg';
import { runningClock } from './clock.js';
import { runtimePolicy } from './runtime-policy.js';
import { startWorkers } from './workers.js';

runtimePolicy(process.env);
const { DATABASE_URL, DEMO_CLOCK_START }=process.env;
if (!DATABASE_URL) throw new Error('DATABASE_URL is required');
const pool=new pg.Pool({connectionString:DATABASE_URL});
startWorkers(pool,runningClock(DEMO_CLOCK_START || undefined),true);
