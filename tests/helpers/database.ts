import { readdir, readFile } from 'node:fs/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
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
 * How the integration suite got its server.
 *
 * `provided`  — an existing Postgres named by TEST_DATABASE_URL or
 *               SUPABASE_DB_URL. The path CI uses, against `supabase start`.
 * `embedded`  — a throwaway PostgreSQL 17 server this process starts itself.
 *               Used on developer machines without Docker.
 *
 * **Either way, each Vitest project gets a brand-new database on that server**
 * (`shared-database.ts`), and a brand-new database is cloned from `template1`.
 * Supabase creates its `auth` schema inside the `postgres` database, not in
 * the template, so a fresh database on a Supabase server has the cluster's
 * roles and no `auth` schema at all — exactly like a fresh database on the
 * embedded server. `supabase-bootstrap.sql` is therefore applied to every
 * fresh database, whichever server it lives on.
 *
 * Until CI's first run this was applied to embedded databases only, on the
 * belief that a Supabase server would already have `auth` everywhere. Locally
 * every suite passed; on GitHub Actions the first migration that references
 * `auth.users` failed with `schema "auth" does not exist`.
 *
 * What proves the migrations against Supabase's *real* `auth` schema is not
 * this suite but `supabase start` itself, which applies every migration to
 * the `postgres` database before the tests begin, and the hosted
 * `supabase db push` after it.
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

/**
 * Databases a test creates for itself, beyond the one per project.
 *
 * They are never dropped during the run. `DROP DATABASE` forces an immediate
 * checkpoint of the whole server and waits for every backend on it to
 * acknowledge releasing the database's files. After a long integration run,
 * with the machine busy, that wait has no useful bound: three such drops queued
 * in one `afterAll` behind a 120-second hook timeout were the flaky teardown of
 * `database-provisioning.test.ts` (QA finding M7). Measured alone the same drop
 * takes a few hundred milliseconds; under load it did not finish.
 *
 * So a scratch database outlives its test. On the embedded server it goes with
 * the server, whose data directory is deleted at shutdown. On a provided server
 * the next run sweeps it, once, before any project database exists — when the
 * server is idle and a drop is cheap. CI's provided server is discarded by
 * `supabase stop --no-backup` regardless.
 */
export const SCRATCH_DATABASE_PREFIX = 'argaman_probe_';

/** Exactly the names `scratchDatabaseName` produces, and nothing a person would create. */
const SCRATCH_DATABASE_PATTERN = '^argaman_probe_[0-9a-f]{12}$';

export function scratchDatabaseName(suffix: string): string {
  const name = `${SCRATCH_DATABASE_PREFIX}${suffix}`;
  if (!new RegExp(SCRATCH_DATABASE_PATTERN).test(name)) {
    throw new Error(`Not a scratch database name: ${name}`);
  }
  return name;
}

/**
 * Which of these names the sweep would drop, decided by PostgreSQL's own regex
 * engine — the same predicate the sweep runs against `pg_database`.
 */
export async function scratchNamesAmong(
  client: Client,
  candidates: readonly string[],
): Promise<string[]> {
  const { rows } = await client.query<{ name: string }>(
    `select name from unnest($1::text[]) as name where name ~ $2 order by name`,
    [candidates, SCRATCH_DATABASE_PATTERN],
  );
  return rows.map((row) => row.name);
}

/**
 * Drops scratch databases left by earlier runs on a provided server.
 *
 * Best effort and bounded: each drop may take at most a minute, and a failure is
 * reported rather than allowed to stop a run that has not started yet. It only
 * ever matches the strict scratch pattern.
 */
async function sweepScratchDatabases(connectionString: string): Promise<void> {
  const url = new URL(connectionString);
  url.pathname = '/postgres';
  const admin = new Client({ connectionString: url.toString() });
  try {
    await admin.connect();
    await admin.query(`set statement_timeout = '60s'`);
    await admin.query(`set lock_timeout = '10s'`);
    const { rows } = await admin.query<{ datname: string }>(`select datname from pg_database`);
    const stale = await scratchNamesAmong(
      admin,
      rows.map((row) => row.datname),
    );
    for (const datname of stale) {
      try {
        await admin.query(
          `drop database if exists ${admin.escapeIdentifier(datname)} with (force)`,
        );
      } catch (error) {
        console.warn(`Could not sweep the scratch database ${datname}: ${String(error)}`);
      }
    }
  } catch (error) {
    console.warn(`Skipped sweeping scratch databases: ${String(error)}`);
  } finally {
    await admin.end().catch(() => undefined);
  }
}

interface AsyncExitHook {
  hookedEvents: () => string[];
  unhookEvent: (event: string) => void;
}

/**
 * Keeps a failed run's exit code.
 *
 * `embedded-postgres` registers `async-exit-hook` when it is loaded, so its
 * servers are stopped whatever way the process ends. That library hooks
 * `beforeExit` with a fixed code of **0**: when Node reaches `beforeExit` it
 * runs the hooks and then calls `process.exit(0)` — explicitly, which overrides
 * the `process.exitCode = 1` Vitest has already set for a failed test. Every
 * process that took the embedded path therefore exited 0 with tests failing:
 * every local run on a machine without Docker, and CI's offline suite too.
 * The CI database job never noticed, because it uses a provided server and
 * never loads the library.
 *
 * The two exit-path hooks are removed, and only those. `beforeExit` is the one
 * that forces the 0. `exit` has to go with it: that event cannot run async
 * work, so the library calls its async shutdown hook there with no callback,
 * which throws `done is not a function` and turns a *passing* run into exit 1.
 * It only ever stayed quiet because `beforeExit` used to fire first. This
 * harness stops the server itself, in `shutdown` below, before the process gets
 * anywhere near exiting; the signal hooks stay, so an interrupted run still
 * stops its server and still exits non-zero. The library is resolved from
 * `embedded-postgres` itself, so this is the instance that package registered —
 * and if its shape ever changes, this fails loudly rather than letting failures
 * pass silently again.
 */
function keepExitCodeThroughEmbeddedShutdown(): void {
  const fromEmbeddedPostgres = createRequire(
    createRequire(import.meta.url).resolve('embedded-postgres'),
  );
  const hook = fromEmbeddedPostgres('async-exit-hook') as Partial<AsyncExitHook>;
  if (typeof hook.hookedEvents !== 'function' || typeof hook.unhookEvent !== 'function') {
    throw new Error(
      'async-exit-hook no longer exposes hookedEvents/unhookEvent. The embedded test server ' +
        'would force exit code 0 on a failed run; see keepExitCodeThroughEmbeddedShutdown.',
    );
  }
  for (const event of ['beforeExit', 'exit']) {
    if (hook.hookedEvents().includes(event)) hook.unhookEvent(event);
    if (hook.hookedEvents().includes(event)) {
      throw new Error(`Could not remove the ${event} hook that overrides the exit code.`);
    }
  }
}

export async function provisionDatabase(): Promise<ProvisionedDatabase> {
  const configured = configuredConnectionString();
  if (configured) {
    assertDisposableDatabase(configured);
    await sweepScratchDatabases(configured);
    return {
      connectionString: configured,
      provisioning: 'provided',
      shutdown: async () => {
        /* Not ours to stop. */
      },
    };
  }

  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  keepExitCodeThroughEmbeddedShutdown();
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
 * What every migration and every RLS case assumes is present before the first
 * migration runs. Checked, not assumed, so a database that lacks it fails here
 * with a sentence naming the gap rather than halfway through a migration.
 */
export async function assertSupabaseSurface(
  client: Client,
  provisioning: DatabaseProvisioning,
): Promise<void> {
  const { rows } = await client.query<{
    auth_schema: boolean;
    auth_users: boolean;
    auth_uid: boolean;
    can_be_authenticated: boolean;
  }>(
    `select
       exists (select 1 from pg_namespace where nspname = 'auth') as auth_schema,
       to_regclass('auth.users') is not null as auth_users,
       to_regprocedure('auth.uid()') is not null as auth_uid,
       pg_has_role(current_user, 'authenticated', 'member') as can_be_authenticated`,
  );
  const surface = rows[0];
  const missing = Object.entries(surface ?? {})
    .filter(([, present]) => present !== true)
    .map(([name]) => name);
  if (surface === undefined || missing.length > 0) {
    throw new Error(
      `The test database (${provisioning}) is missing what the migrations and RLS cases need: ` +
        `${missing.join(', ')}. supabase-bootstrap.sql should have provided it; see ` +
        'tests/helpers/database.ts.',
    );
  }
}

/**
 * Applies the schema from zero: the Supabase bootstrap, a check that it took,
 * then every migration in filename order, inside one transaction per migration
 * so a failure names the file that broke.
 */
export async function applySchema(
  connectionString: string,
  provisioning: DatabaseProvisioning,
): Promise<void> {
  const client = new Client({ connectionString });
  await client.connect();
  try {
    // Every provisioning: the database is new either way (see above).
    await client.query(await readSqlFile(SUPABASE_BOOTSTRAP_SQL));
    await assertSupabaseSurface(client, provisioning);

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
