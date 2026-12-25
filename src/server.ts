import pg from 'pg';
import { createApp } from './app.js';
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
createApp(new pg.Pool({ connectionString: process.env.DATABASE_URL })).listen(Number(process.env.PORT ?? 3000));
