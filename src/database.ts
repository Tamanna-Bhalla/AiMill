import type pg from 'pg';
import type { Clock } from './clock.js';

export type Tenant = <T>(organizationId: string, operation: (client: pg.PoolClient) => Promise<T>) => Promise<T>;

export function tenantTransactions(pool: pg.Pool, now: Clock): Tenant {
  return async (organizationId, operation) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('app.org',$1,true), set_config('app.now',$2,true)",
        [organizationId, now().toISOString()]);
      const result = await operation(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  };
}
