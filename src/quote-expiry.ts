import type pg from 'pg';

export async function expireQuotes(pool: pg.Pool, now: Date) {
  const { rows: [{ expired }] } = await pool.query<{ expired: number }>('SELECT expire_quotes($1) AS expired', [now]);
  return expired;
}

export function startQuoteExpiry(pool: pg.Pool, now: () => Date, keepAlive = false) {
  async function tick() {
    try {
      while (await expireQuotes(pool, now()) === 100) {
        // A full batch may leave other due quotes for this tick.
      }
    } catch (error) {
      console.error('Quote expiry worker', error instanceof Error ? error.name : 'Error');
    } finally {
      const timer=setTimeout(() => void tick(),5000);
      if (!keepAlive) timer.unref();
    }
  }
  void tick();
}
