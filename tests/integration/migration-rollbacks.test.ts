import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { describe, expect, inject, it } from 'vitest';
import { Client, Pool } from 'pg';

import { SEED_SQL, SUPABASE_BOOTSTRAP_SQL, scratchDatabaseName } from '../helpers/database.ts';
import { createCustomer, createSite, createTicket } from '../helpers/factories.ts';
import {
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
  options: { stagingLike: boolean },
): Promise<{ migrations: MigrationFile[] }> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(readFileSync(SUPABASE_BOOTSTRAP_SQL, 'utf8'));
    if (options.stagingLike) {
      await client.query(`create schema supabase_migrations;
        create table supabase_migrations.schema_migrations
          (version text not null primary key, statements text[], name text)`);
    }
    for (const migration of prefix) {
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
      const month = prefix.find((migration) => migration.version === MONTH);
      if (month !== undefined) await client.query(readFileSync(month.file, 'utf8'));
    }
  } finally {
    await client.end();
  }
  return { migrations: prefix };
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
async function writeRealBusiness(url: string): Promise<{ customerId: string; ticketId: string }> {
  const pool = new Pool({ connectionString: url, max: 1 });
  try {
    const customerId = await createCustomer(pool, 'לקוח אמיתי');
    const siteId = await createSite(pool, customerId, 'סניף אמיתי');
    const ticketId = await createTicket(pool, siteId, { createdByEmployeeId: DEMO_OFFICE });
    return { customerId, ticketId };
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
  it('takes the newest reversible migrations down and up, and the schema and every row come back identical', async () => {
    const url = await scratch();
    const { migrations } = await build(url, { stagingLike: false });

    await withClient(url, async (client) => {
      const schemaBefore = await schemaFingerprint(client, ['public']);
      const dataBefore = await dataFingerprint(client, ['public']);

      const result = await downUpCheck(client, { migrations });

      expect(result.status, JSON.stringify(result)).toBe('passed');
      expect(result.versions).toEqual(expect.arrayContaining([MONTH, FLAG]));
      expect(result.k).toBeGreaterThanOrEqual(2);
      expect(result.schema!.equal).toBe(true);
      expect(result.keptData!.equal).toBe(true);
      expect(result.survivedDown!.equal).toBe(true);

      // Independently of the check's own bookkeeping: structure, privileges
      // and every row of every table, with nothing excluded.
      const schemaAfter = await schemaFingerprint(client, ['public']);
      const dataAfter = await dataFingerprint(client, ['public']);
      expect(schemaAfter.hash).toBe(schemaBefore.hash);
      expect(schemaAfter.aclHash).toBe(schemaBefore.aclHash);
      expect(dataAfter.hash).toBe(dataBefore.hash);
      expect(Object.keys(dataAfter.tables).length).toBeGreaterThan(40);
    });
  }, 240_000);
});

describe('the down scripts on a Staging-like database', () => {
  it('keep every row that is not demonstration data through each down script, and lose only what their headers declare', async () => {
    const url = await scratch();
    await build(url, { stagingLike: true });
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

  it('pass the down/up check with the CLI history restored row for row', async () => {
    const url = await scratch();
    const { migrations } = await build(url, { stagingLike: true });
    await writeRealBusiness(url);

    await withClient(url, async (client) => {
      const history = await one(
        client,
        `select jsonb_agg(m order by version) as v from supabase_migrations.schema_migrations m`,
      );
      const result = await downUpCheck(client, { migrations });
      expect(result.status, JSON.stringify(result)).toBe('passed');
      expect(result.versions).toEqual(expect.arrayContaining([MONTH, FLAG]));
      expect(result.lostRows!.before).toBeGreaterThan(0);
      expect(result.lostRows!.after).toBe(result.lostRows!.before);
      expect(result.lostRows!.identicalAfterUp).toBe(true);
      expect(
        await one(
          client,
          `select jsonb_agg(m order by version) as v from supabase_migrations.schema_migrations m`,
        ),
      ).toEqual(history);
    });
  }, 240_000);

  it('refuse, changing nothing, where history outside the demonstration data points into it - as on Staging', async () => {
    const url = await scratch();
    const { migrations } = await build(url, { stagingLike: true });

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
