import pg from 'pg';

export async function assertTestDatabase(...pools: pg.Pool[]) {
  const databases = await Promise.all(pools.map(async pool => {
    const { rows: [row] } = await pool.query<{name: string}>('SELECT current_database() AS name');
    if (!row.name.endsWith('_test')) {
      throw new Error('Refusing to run tests against a database whose name does not end in _test');
    }
    return row.name;
  }));
  if (new Set(databases).size !== 1) throw new Error('Test connections must use the same database name');
}
