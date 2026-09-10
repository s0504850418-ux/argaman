import { readdir, readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { Client, Pool, types as pgTypes } from 'pg';

/*
 * A DATE is a business date, and it stays a string.
 *
 * node-postgres parses a `date` column into a JavaScript Date at local
 * midnight, which attaches a time and a timezone to a value that has neither.
 * An IsoDate is what the cancellation windows and the visit generator are
 * written against, and they read it by splitting on the dash, so a Date is a
 * runtime failure rather than an off-by-one.
 *
 * The production driver is configured the same way in
 * supabase/functions/api/index.ts. Both must agree, or the suite proves
 * something about a system that is not the one deployed.
 */
const POSTGRES_DATE_OID = 1082;
pgTypes.setTypeParser(POSTGRES_DATE_OID, (value: string) => value);

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..', '..');
export const MIGRATIONS_DIR = path.join(REPO_ROOT, 'supabase', 'migrations');
export const SUPABASE_BOOTSTRAP_SQL = path.join(
  REPO_ROOT,
  'tests',
  'fixtures',
  'supabase-bootstrap.sql',
);
export const SEED_SQL = path.join(REPO_ROOT, 'supabase', 'seed.sql');

/**
 * How the integration suite got its database.
 *
 * `provided`  — an existing Postgres named by TEST_DATABASE_URL or
 *               SUPABASE_DB_URL. This is the canonical path, and the one CI
 *               uses: `supabase start` gives a database identical to the one
 *               production runs on.
 * `embedded`  — a throwaway PostgreSQL 17 server this process starts itself.
 *               Used on developer machines without Docker. Same real Postgres,
 *               same real RLS engine; only the surrounding Supabase services
 *               are absent, which is why `supabase-bootstrap.sql` recreates
 *               the `auth` schema those services would have provided.
 */
export type DatabaseProvisioning = 'provided' | 'embedded';

export interface ProvisionedDatabase {
  connectionString: string;
  provisioning: DatabaseProvisioning;
  shutdown: () => Promise<void>;
}

const EMBEDDED_DATABASE = 'argaman_test';

/**
 * Asks the OS for a free port rather than assuming one.
 *
 * A fixed port collides with a previous run whose server has not finished
 * shutting down, and with a developer who happens to have something else
 * listening. Both failures look like an unrelated connection error much later
 * in the run.
 */
async function freePort(): Promise<number> {
  if (process.env['ARGAMAN_TEST_PG_PORT']) {
    return Number(process.env['ARGAMAN_TEST_PG_PORT']);
  }
  const { createServer } = await import('node:net');
  return new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        server.close();
        reject(new Error('Could not determine a free port for the test database.'));
        return;
      }
      const { port } = address;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

function configuredConnectionString(): string | null {
  const explicit = process.env['TEST_DATABASE_URL']?.trim();
  if (explicit) return explicit;
  const supabase = process.env['SUPABASE_DB_URL']?.trim();
  if (supabase) return supabase;
  return null;
}

/**
 * Refuses to run against anything that looks like a real environment. The
 * suite drops and recreates the schema on every run, so pointing it at a
 * shared database would destroy data.
 */
export function assertDisposableDatabase(connectionString: string): void {
  const url = new URL(connectionString);
  const host = url.hostname.toLowerCase();
  const isLocalHost =
    host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === 'db';
  if (!isLocalHost) {
    throw new Error(
      `Refusing to run the integration suite against a non-local database host "${host}". ` +
        'The suite recreates the schema on every run. Point TEST_DATABASE_URL at local ' +
        'Supabase or leave it unset to use an ephemeral embedded Postgres.',
    );
  }
}

export async function provisionDatabase(): Promise<ProvisionedDatabase> {
  const configured = configuredConnectionString();
  if (configured) {
    assertDisposableDatabase(configured);
    return {
      connectionString: configured,
      provisioning: 'provided',
      shutdown: async () => {
        /* Not ours to stop. */
      },
    };
  }

  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const databaseDir = mkdtempSync(path.join(tmpdir(), 'argaman-pg-'));
  const port = await freePort();
  const server = new EmbeddedPostgres({
    databaseDir,
    user: 'postgres',
    password: 'postgres',
    port,
    /*
     * "Persistent" only so the library leaves the directory alone.
     *
     * With `persistent: false` the library removes the data directory itself
     * the moment the server process has exited — and on Windows, where it
     * force-kills the process, the backend's file handles are not always
     * released by then, so the removal fails with ENOTEMPTY from inside
     * `stop()` and a run with every test green exits red. The directory is a
     * fresh temporary one either way; `shutdown` below removes it with retries.
     */
    persistent: true,
  });

  await server.initialise();
  await server.start();
  await server.createDatabase(EMBEDDED_DATABASE);

  const connectionString = `postgresql://postgres:postgres@127.0.0.1:${port}/${EMBEDDED_DATABASE}`;

  return {
    connectionString,
    provisioning: 'embedded',
    shutdown: async () => {
      await server.stop();
      /*
       * Windows may still hold a handle on a data file for a moment after the
       * server has stopped, and `rmdir` then fails with ENOTEMPTY — which
       * turned a run with every test green into a failed exit code. Node
       * retries those errors with a linear backoff when asked; and a temporary
       * directory that outlives the run is harmless, so a directory that
       * still will not go is left rather than allowed to fail the suite.
       */
      try {
        rmSync(databaseDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
      } catch (error) {
        console.warn(
          `Could not remove the temporary database directory ${databaseDir}: ${String(error)}`,
        );
      }
    },
  };
}

async function readSqlFile(file: string): Promise<string> {
  return readFile(file, 'utf8');
}

export async function listMigrationFiles(): Promise<string[]> {
  const entries = await readdir(MIGRATIONS_DIR);
  return entries
    .filter((name) => name.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b, 'en'))
    .map((name) => path.join(MIGRATIONS_DIR, name));
}

/**
 * Applies the schema from zero: bootstrap (embedded only), then every
 * migration in filename order, inside one transaction per migration so a
 * failure names the file that broke.
 */
export async function applySchema(
  connectionString: string,
  provisioning: DatabaseProvisioning,
): Promise<void> {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    if (provisioning === 'embedded') {
      await client.query(await readSqlFile(SUPABASE_BOOTSTRAP_SQL));
    }

    for (const file of await listMigrationFiles()) {
      const sql = await readSqlFile(file);
      try {
        await client.query('begin');
        await client.query(sql);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw new Error(`Migration failed: ${path.basename(file)}\n${String(error)}`);
      }
    }
  } finally {
    await client.end();
  }
}

export function createPool(connectionString: string): Pool {
  return new Pool({ connectionString, max: 8 });
}
