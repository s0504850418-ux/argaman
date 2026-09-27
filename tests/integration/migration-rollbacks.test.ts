import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, inject, it } from 'vitest';
import { Client, Pool } from 'pg';

import { SEED_SQL, SUPABASE_BOOTSTRAP_SQL, scratchDatabaseName } from '../helpers/database.ts';
import { createCustomer, createSite, createTicket } from '../helpers/factories.ts';
import {
  ROLLBACK_CUTOFF_VERSION,
  checkablePrefix,
  dataFingerprint,
  downUpCheck,
  listMigrations,
  listRollbacks,
  schemaFingerprint,
} from '../../scripts/db-rollback/rollback-check.mjs';
import type { MigrationFile } from '../../scripts/db-rollback/rollback-check.mjs';

/**
 * The rollback path, proven on a real database (Doc 2 section 19.19;
 * docs/RELEASE.md section 3.7).
 *
 * Each case builds its own database from zero on the suite's server: the
 * migrations up to the first one still awaiting its down script
 * (checkablePrefix), in order. Then the down scripts of the newest reversible
 * migrations run newest first and the migrations are applied again oldest
 * first, and the schema and the data are fingerprinted around it.
 *
 * A forward-fix-only migration is a barrier: nothing older than it can be
 * rolled back while it stands. So the migrations past the cutoff fall into
 * runs of reversible ones between barriers, and each run is checked on a
 * database built up to its newest migration - the state in which that run is
 * the newest thing that can go down.
 *
 * "Staging-like" means built the way Staging was: the CLI's history table
 * filled as `supabase db push` fills it, the seed, and then the
 * demonstration month - which loads only once the seed's staff and price
 * list exist.
 *
 * The databases are scratch databases, swept by the harness (see
 * SCRATCH_DATABASE_PREFIX in tests/helpers/database.ts).
 */

const FLAG = '20260927300000';
const MONTH = '20260927300100';
const DEMO_OWNER = '10000000-0000-4000-8000-000000000001';
const DEMO_OFFICE = '10000000-0000-4000-8000-000000000002';

const prefix = checkablePrefix(listMigrations());
const rollbacks = listRollbacks();
const downOf = (version: string) => rollbacks.find((rollback) => rollback.version === version)!;

/** The runs of reversible migrations past the cutoff, oldest first. */
function reversibleRuns(): MigrationFile[][] {
  const found: MigrationFile[][] = [];
  let current: MigrationFile[] = [];
  for (const migration of prefix) {
    if (migration.version === null || migration.version < ROLLBACK_CUTOFF_VERSION) continue;
    if (
      rollbacks.find((rollback) => rollback.version === migration.version)?.header.policy ===
      'reversible'
    ) {
      current.push(migration);
    } else {
      if (current.length > 0) found.push(current);
      current = [];
    }
  }
  if (current.length > 0) found.push(current);
  return found;
}

const runs = reversibleRuns();
const forwardFixOnly = rollbacks.filter(
  (rollback) => rollback.header.policy === 'forward-fix-only',
);

/** The checkout's migrations up to and including `version`. */
function upTo(version: string): MigrationFile[] {
  return prefix.slice(0, prefix.findIndex((migration) => migration.version === version) + 1);
}

function onSameServer(databaseName: string): string {
  const url = new URL(inject('databaseUrl'));
  url.pathname = `/${databaseName}`;
  return url.toString();
}

async function scratch(): Promise<string> {
  const name = scratchDatabaseName(randomUUID().replace(/-/g, '').slice(0, 12));
  const admin = new Client({ connectionString: onSameServer('postgres') });
  await admin.connect();
  try {
    await admin.query(`create database ${name}`);
  } finally {
    await admin.end();
  }
  return onSameServer(name);
}

async function build(
  url: string,
  options: { stagingLike: boolean; migrations?: MigrationFile[] },
): Promise<{ migrations: MigrationFile[] }> {
  const migrations = options.migrations ?? prefix;
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(readFileSync(SUPABASE_BOOTSTRAP_SQL, 'utf8'));
    if (options.stagingLike) {
      await client.query(`create schema supabase_migrations;
        create table supabase_migrations.schema_migrations
          (version text not null primary key, statements text[], name text)`);
    }
    for (const migration of migrations) {
      const sql = readFileSync(migration.file, 'utf8');
      await client.query('begin');
      await client.query(sql);
      if (options.stagingLike) {
        await client.query(
          `insert into supabase_migrations.schema_migrations (version, statements, name)
           values ($1, $2, $3)`,
          [migration.version, [sql], migration.name],
        );
      }
      await client.query('commit');
    }
    if (options.stagingLike) {
      await client.query(readFileSync(SEED_SQL, 'utf8'));
      const month = migrations.find((migration) => migration.version === MONTH);
      if (month !== undefined) await client.query(readFileSync(month.file, 'utf8'));
    }
  } finally {
    await client.end();
  }
  return { migrations };
}

async function withClient<T>(url: string, work: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

async function one<T>(client: Client, sql: string, values: unknown[] = []): Promise<T> {
  const { rows } = await client.query<{ v: T }>(sql, values);
  return rows[0]!.v;
}

async function demoCustomers(client: Client): Promise<number> {
  return Number(await one(client, `select count(*) as v from public.customers where is_demo`));
}

async function historyVersions(client: Client): Promise<string[]> {
  const { rows } = await client.query<{ version: string }>(
    `select version from supabase_migrations.schema_migrations where version = any($1) order by 1`,
    [[FLAG, MONTH]],
  );
  return rows.map((row) => row.version);
}

/** A customer, site and ticket that are not demonstration data. */
async function writeRealBusiness(
  url: string,
): Promise<{ customerId: string; siteId: string; ticketId: string }> {
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    const customerId = await createCustomer(pool, 'לקוח אמיתי');
    const siteId = await createSite(pool, customerId, 'סניף אמיתי');
    const ticketId = await createTicket(pool, siteId, { createdByEmployeeId: DEMO_OFFICE });
    return { customerId, siteId, ticketId };
  } finally {
    await pool.end();
  }
}

async function rowOf(client: Client, table: string, id: string): Promise<unknown> {
  return one(client, `select to_jsonb(t) - 'is_demo' as v from public.${table} t where id = $1`, [
    id,
  ]);
}

describe('the down/up check on a fresh database', () => {
  it('finds reversible runs past the cutoff to check', () => {
    expect(runs.length).toBeGreaterThanOrEqual(1);
    expect(runs.flat().map((migration) => migration.version)).toEqual(
      expect.arrayContaining([FLAG, MONTH]),
    );
  });

  it.each(runs.map((run) => [run.map((migration) => migration.version).join(', '), run] as const))(
    'takes the run %s down and up, and the schema, the privileges and every row come back identical',
    async (_label, run) => {
      const url = await scratch();
      const newest = run.at(-1)!.version!;
      const { migrations } = await build(url, { stagingLike: false, migrations: upTo(newest) });

      await withClient(url, async (client) => {
        const schemaBefore = await schemaFingerprint(client, ['public']);
        const dataBefore = await dataFingerprint(client, ['public']);

        const result = await downUpCheck(client, { migrations });

        expect(result.status, JSON.stringify(result)).toBe('passed');
        expect(result.versions).toEqual(run.map((migration) => migration.version).reverse());
        expect(result.k).toBe(run.length);
        expect(result.schema!.equal).toBe(true);
        expect(result.keptData!.equal).toBe(true);
        expect(result.survivedDown!.equal).toBe(true);

        // Independently of the check's own bookkeeping: structure, privileges
        // and every row of every table, except a table a header declares
        // lost (it comes back empty).
        const lostTables = result.declaredLoss!.tables;
        const schemaAfter = await schemaFingerprint(client, ['public']);
        const dataAfter = await dataFingerprint(client, ['public']);
        expect(schemaAfter.hash).toBe(schemaBefore.hash);
        expect(schemaAfter.aclHash).toBe(schemaBefore.aclHash);
        const kept = (fingerprint: typeof dataBefore) =>
          Object.fromEntries(
            Object.entries(fingerprint.tables)
              .filter(([key]) => !lostTables.includes(key))
              .map(([key, value]) => [key, `${value.count}:${value.hash}`]),
          );
        expect(kept(dataAfter)).toEqual(kept(dataBefore));
        expect(Object.keys(dataAfter.tables).length).toBeGreaterThan(40);
      });
    },
    240_000,
  );

  it('stops at every forward-fix-only migration, whose down script refuses and changes nothing', async () => {
    expect(forwardFixOnly.map((rollback) => rollback.version)).toEqual(
      expect.arrayContaining(['20260927400000', '20260927410000', '20260927495000']),
    );
    const url = await scratch();
    const { migrations } = await build(url, { stagingLike: false });

    await withClient(url, async (client) => {
      const schemaBefore = await schemaFingerprint(client, ['public']);
      const dataBefore = await dataFingerprint(client, ['public']);
      for (const rollback of forwardFixOnly) {
        await expect(client.query(rollback.sql), rollback.filename).rejects.toThrow(
          new RegExp(`rollback of ${rollback.version!} refused: forward-fix only`),
        );
      }
      const schemaAfter = await schemaFingerprint(client, ['public']);
      expect(schemaAfter.hash).toBe(schemaBefore.hash);
      expect(schemaAfter.aclHash).toBe(schemaBefore.aclHash);
      expect((await dataFingerprint(client, ['public'])).hash).toBe(dataBefore.hash);

      // On the whole checkout the check goes down to the newest barrier and
      // no further. When the newest migration is itself the barrier (since
      // 20260927495000, a security control) there is nothing above it to
      // take down, and the check says so rather than touching anything.
      const barriers = new Set(forwardFixOnly.map((rollback) => rollback.version));
      const newestBarrier = [...migrations]
        .reverse()
        .find((migration) => barriers.has(migration.version))!.version!;
      const above = migrations
        .filter((migration) => migration.version! > newestBarrier)
        .map((migration) => migration.version)
        .reverse();
      const result = await downUpCheck(client, { migrations });
      if (above.length === 0) {
        expect(result.status, JSON.stringify(result)).toBe('nothing-to-check');
        expect(result.stoppedAt!.version).toBe(newestBarrier);
      } else {
        expect(result.status, JSON.stringify(result)).toBe('passed');
        expect(result.versions).toEqual(above);
      }
      expect(result.stoppedAt!.reason).toMatch(/^forward-fix only: /);
    });
  }, 240_000);
});

describe('the down scripts on a Staging-like database', () => {
  it('keep every row that is not demonstration data through each down script, and lose only what their headers declare', async () => {
    // Up to the month: past it stand forward-fix-only migrations, and nothing
    // older than a barrier goes down while it stands.
    const url = await scratch();
    await build(url, { stagingLike: true, migrations: upTo(MONTH) });
    const real = await writeRealBusiness(url);

    await withClient(url, async (client) => {
      await client.query(`update public.employees set show_demo_data = false where id = $1`, [
        DEMO_OWNER,
      ]);
      expect(await demoCustomers(client)).toBe(6);
      const customerBefore = await rowOf(client, 'customers', real.customerId);
      const ticketBefore = await rowOf(client, 'tickets', real.ticketId);
      const plainBefore = await dataFingerprint(client, ['public'], {
        rows: 'kept',
        losesRowsWhere: ['is_demo'],
        excludeColumns: ['public.employees.show_demo_data'],
      });

      // The month goes: its rows, and its history row. Nothing else.
      await client.query(downOf(MONTH).sql);
      expect(await demoCustomers(client)).toBe(0);
      expect(await historyVersions(client)).toEqual([FLAG]);
      expect(await rowOf(client, 'customers', real.customerId)).toEqual(customerBefore);
      expect(await rowOf(client, 'tickets', real.ticketId)).toEqual(ticketBefore);

      // The flag goes: the column, the switch, the triggers. Every row stays.
      await client.query(downOf(FLAG).sql);
      expect(
        await one(
          client,
          `select count(*)::int as v from information_schema.columns
            where table_schema = 'public' and column_name in ('is_demo', 'show_demo_data')`,
        ),
      ).toBe(0);
      expect(await historyVersions(client)).toEqual([]);
      expect(await rowOf(client, 'customers', real.customerId)).toEqual(customerBefore);
      expect(await rowOf(client, 'tickets', real.ticketId)).toEqual(ticketBefore);

      // Up again, as `supabase db push` would.
      for (const version of [FLAG, MONTH]) {
        const migration = prefix.find((entry) => entry.version === version)!;
        await client.query(readFileSync(migration.file, 'utf8'));
      }
      expect(await demoCustomers(client)).toBe(6);
      expect(await rowOf(client, 'customers', real.customerId)).toEqual(customerBefore);
      expect(await rowOf(client, 'tickets', real.ticketId)).toEqual(ticketBefore);
      // The declared loss, and only it: the switch is back at its default.
      expect(
        await one(client, `select show_demo_data as v from public.employees where id = $1`, [
          DEMO_OWNER,
        ]),
      ).toBe(true);
      const plainAfter = await dataFingerprint(client, ['public'], {
        rows: 'kept',
        losesRowsWhere: ['is_demo'],
        excludeColumns: ['public.employees.show_demo_data'],
      });
      expect(plainAfter.hash).toBe(plainBefore.hash);
    });
  }, 240_000);

  it.each(runs.map((run) => [run.map((migration) => migration.version).join(', '), run] as const))(
    'pass the down/up check over the run %s with the CLI history restored row for row',
    async (_label, run) => {
      const url = await scratch();
      const { migrations } = await build(url, {
        stagingLike: true,
        migrations: upTo(run.at(-1)!.version!),
      });
      await writeRealBusiness(url);

      await withClient(url, async (client) => {
        const history = await one(
          client,
          `select jsonb_agg(m order by version) as v from supabase_migrations.schema_migrations m`,
        );
        const result = await downUpCheck(client, { migrations });
        expect(result.status, JSON.stringify(result)).toBe('passed');
        expect(result.versions).toEqual(run.map((migration) => migration.version).reverse());
        if (result.versions.includes(MONTH)) {
          // The month's rows: gone with the down script, back with the migration.
          expect(result.lostRows!.before).toBeGreaterThan(0);
          expect(result.lostRows!.after).toBe(result.lostRows!.before);
          expect(result.lostRows!.identicalAfterUp).toBe(true);
        }
        expect(
          await one(
            client,
            `select jsonb_agg(m order by version) as v from supabase_migrations.schema_migrations m`,
          ),
        ).toEqual(history);
      });
    },
    240_000,
  );

  it('refuse, changing nothing, where the data would make the rollback unsafe: a test SOS call, an unspent recovery code, two charges on one start', async () => {
    const url = await scratch();
    // Built up to the sink: past it stands 20260927495000, a forward-fix-only
    // barrier, and on a database that has it the check reaches nothing.
    const { migrations } = await build(url, {
      stagingLike: true,
      migrations: upTo('20260927490000'),
    });
    const real = await writeRealBusiness(url);

    await withClient(url, async (client) => {
      const before = await dataFingerprint(client, ['public', 'supabase_migrations']);

      // A test call: without its column it would read as a real emergency.
      await client.query('begin');
      await client.query(
        `insert into public.sos_requests
           (site_id, assigned_employee_id, arrival_target_at, created_by_employee_id, test_mode)
         values ($1, '10000000-0000-4000-8000-000000000004', now() + interval '3 hours', $2, true)`,
        [real.siteId, DEMO_OFFICE],
      );
      await expect(client.query(downOf('20260927490000').sql)).rejects.toThrow(
        /rollback of 20260927490000 refused: 1 SOS call\(s\) and 0 deliveries are marked test_mode/,
      );
      await client.query('rollback');

      // An unspent recovery code: an enrolled person's only way back in.
      await client.query('begin');
      await client.query(
        `insert into public.mfa_recovery_codes (auth_user_id, code_hash)
         select auth_user_id, 'pbkdf2-sha256$600000$' || repeat('a', 22) || '$' || repeat('b', 43)
           from public.employees where id = $1`,
        [DEMO_OWNER],
      );
      await expect(client.query(downOf('20260927430000').sql)).rejects.toThrow(
        /rollback of 20260927430000 refused: 1 recovery code\(s\) are unspent/,
      );
      await client.query('rollback');

      // Two monthly charges on one start: impossible while the newer index
      // stands, so it is dropped first - a database changed by hand.
      await client.query('begin');
      await client.query(`drop index public.charges_one_plan_charge_per_month`);
      await client.query(
        `insert into public.charges
         select (jsonb_populate_record(c, jsonb_build_object('id', gen_random_uuid()))).*
           from public.charges c
          where c.id = (select id from public.charges
                         where charge_type = 'plan_monthly' order by id limit 1)`,
      );
      await expect(client.query(downOf('20260927440000').sql)).rejects.toThrow(
        /rollback of 20260927440000 refused: site .* has 2 plan_monthly charges starting/,
      );
      await client.query('rollback');

      expect((await dataFingerprint(client, ['public', 'supabase_migrations'])).hash).toBe(
        before.hash,
      );

      // With a test call standing, the check stops at the newest script and
      // leaves the database as it found it.
      await client.query(
        `insert into public.sos_requests
           (site_id, assigned_employee_id, arrival_target_at, created_by_employee_id, test_mode)
         values ($1, '10000000-0000-4000-8000-000000000004', now() + interval '3 hours', $2, true)`,
        [real.siteId, DEMO_OFFICE],
      );
      const result = await downUpCheck(client, { migrations });
      expect(result.status).toBe('refused');
      expect(result.refused!.version).toBe('20260927490000');
      expect(result.k).toBe(0);
      expect(result.schema!.equal).toBe(true);
      expect(result.keptData!.equal).toBe(true);
    });
  }, 240_000);

  it('refuse, changing nothing, where history outside the demonstration data points into it - as on Staging', async () => {
    const url = await scratch();
    const { migrations } = await build(url, { stagingLike: true, migrations: upTo(MONTH) });

    await withClient(url, async (client) => {
      const demoSite = await one<string>(
        client,
        `select id as v from public.sites where is_demo order by id limit 1`,
      );
      // audit_log is append-only (Doc 2 section 9) and points at the site.
      await client.query(
        `insert into public.audit_log (action, entity_type, entity_id, site_id)
         values ('site.viewed', 'site', $1, $1)`,
        [demoSite],
      );
      const before = await dataFingerprint(client, ['public', 'supabase_migrations']);

      await expect(client.query(downOf(MONTH).sql)).rejects.toThrow(
        /rollback of 20260927300100 refused: 1 rows outside the demonstration data reference it \(audit_log\.site_id: 1\)/,
      );
      // Nor can the flag go while the month is there.
      await expect(client.query(downOf(FLAG).sql)).rejects.toThrow(/still has rows marked is_demo/);
      expect((await dataFingerprint(client, ['public', 'supabase_migrations'])).hash).toBe(
        before.hash,
      );

      const result = await downUpCheck(client, { migrations });
      expect(result.status).toBe('refused');
      expect(result.refused!.version).toBe(MONTH);
      expect(result.schema!.equal).toBe(true);
      expect(result.keptData!.equal).toBe(true);
      expect(await demoCustomers(client)).toBe(6);
    });
  }, 240_000);
});
