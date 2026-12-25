import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const migrations = new URL('./', import.meta.url);

export async function migrate(client: pg.Client, password: string, adoptBaseline = false) {
  if (!password.trim()) throw new Error('SHOP_APP_PASSWORD is required');
  const files = (await readdir(fileURLToPath(migrations))).filter(name => /^\d{3}_[a-z0-9_]+\.sql$/.test(name)).sort();
  if (new Set(files.map(name => name.slice(0, 3))).size !== files.length) {
    throw new Error('Duplicate migration versions');
  }
  await client.query('BEGIN');
  try {
    await client.query('SELECT pg_advisory_xact_lock(735029154)');
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.schema_migration (
        name text PRIMARY KEY,
        organization_id uuid NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
        applied_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE public.schema_migration ENABLE ROW LEVEL SECURITY
    `);
    const history = await client.query<{name: string}>('SELECT name FROM public.schema_migration ORDER BY name');
    const applied = history.rows.map(row => row.name);
    if (applied.some((name, index) => files[index] !== name)) {
      throw new Error('Migration history is not a prefix of the available migrations');
    }
    if (!applied.length) {
      const { rows: [baseline] } = await client.query(`
        SELECT to_regclass('public.organization') AS organization,
           to_regclass('public.app_user') AS app_user, to_regclass('public.session') AS session,
           to_regclass('public.audit_event') AS audit_event,
           EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shop_app') AS role_exists
      `);
      const tables = [baseline.organization, baseline.app_user, baseline.session, baseline.audit_event];
      if (tables.some(Boolean)) {
        if (!adoptBaseline || !tables.every(Boolean) || !baseline.role_exists) {
          throw new Error('Existing schema requires a complete 001 baseline and explicit ADOPT_BASELINE=1');
        }
        await client.query('INSERT INTO public.schema_migration (name) VALUES ($1)', [files[0]]);
        applied.push(files[0]);
      } else if (baseline.role_exists) {
        // A cluster can host multiple installations. Skip only the original role bootstrap.
        const sql = await readFile(new URL(files[0], migrations), 'utf8');
        await client.query(sql.replace(/^CREATE ROLE shop_app LOGIN PASSWORD 'change_me';\r?$/m, ''));
        await client.query('INSERT INTO public.schema_migration (name) VALUES ($1)', [files[0]]);
        applied.push(files[0]);
      }
    }
    for (const file of files.slice(applied.length)) {
      await client.query(await readFile(new URL(file, migrations), 'utf8'));
      await client.query('INSERT INTO public.schema_migration (name) VALUES ($1)', [file]);
    }
    await client.query(`ALTER ROLE shop_app PASSWORD ${pg.escapeLiteral(password)}`);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { ADMIN_DATABASE_URL, SHOP_APP_PASSWORD, ADOPT_BASELINE } = process.env;
  if (!ADMIN_DATABASE_URL || !SHOP_APP_PASSWORD) throw new Error('ADMIN_DATABASE_URL and SHOP_APP_PASSWORD are required');
  const client = new pg.Client({ connectionString: ADMIN_DATABASE_URL });
  await client.connect();
  try {
    await migrate(client, SHOP_APP_PASSWORD, ADOPT_BASELINE === '1');
  } finally {
    await client.end();
  }
}
