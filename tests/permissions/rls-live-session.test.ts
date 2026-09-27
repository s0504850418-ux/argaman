import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Pool, PoolClient } from 'pg';

import { createPool } from '../helpers/database.ts';
import { buildPermissionWorld } from '../helpers/permission-fixture.ts';
import type { PermissionWorld } from '../helpers/permission-fixture.ts';
import { asAuthUser } from '../helpers/rls.ts';
import type { AuthUserOptions } from '../helpers/rls.ts';

/**
 * The data plane asks what the API asks (20260927495000).
 *
 * The API refuses a token whose session has ended and a management token at
 * aal1 whose account holds a verified second factor. PostgREST checks only
 * the signature, and `authenticated` keeps SELECT under RLS as the second
 * layer, so without this a signed-out phone kept reading for the rest of its
 * token's life, and the owner's password alone — no TOTP — read every
 * customer's data straight from the tables.
 *
 * Every case here is a real `authenticated` connection with the claims
 * PostgREST would set: `sub`, `session_id`, `aal`. What changes is only the
 * session behind the token and the second factor of the account; who may see
 * what is still the permissive policies' decision, and the cases that should
 * read still read exactly that.
 */

let pool: Pool;
let world: PermissionWorld;

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  world = await buildPermissionWorld(pool);
}, 120_000);

afterAll(async () => {
  await pool.end();
});

/** Tables a person reads every day, each with rows in both tenants. */
const HOT_TABLES = [
  'sites',
  'customers',
  'visits',
  'tickets',
  'sos_requests',
  'charges',
  'payments',
  'site_plans',
  'employees',
  'customer_users',
  'audit_log',
] as const;

async function counts(
  authUserId: string,
  options: AuthUserOptions = {},
): Promise<Record<string, number>> {
  return asAuthUser(
    pool,
    authUserId,
    async (client) => {
      const out: Record<string, number> = {};
      for (const table of HOT_TABLES) {
        const { rows } = await client.query<{ n: number }>(
          `select count(*)::int as n from public.${table}`,
        );
        out[table] = rows[0]!.n;
      }
      return out;
    },
    options,
  );
}

function zeros(): Record<string, number> {
  return Object.fromEntries(HOT_TABLES.map((table) => [table, 0]));
}

function total(seen: Record<string, number>): number {
  return Object.values(seen).reduce((sum, n) => sum + n, 0);
}

const enrolTotp =
  (authUserId: string, status: 'verified' | 'unverified' = 'verified') =>
  async (client: PoolClient) => {
    await client.query(
      `insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status)
       values ($1, $2, 'phone', 'totp'::auth.factor_type, $3::auth.factor_status)`,
      [randomUUID(), authUserId, status],
    );
  };

describe('a session that is not live reads nothing', () => {
  const people = () => ({
    owner_admin: world.employees.owner_admin.authUserId,
    office_staff: world.employees.office_staff.authUserId,
    technician: world.employees.technician.authUserId,
    account_owner: world.tenantA.accountOwner.authUserId,
    site_employee: world.tenantA.siteEmployee.authUserId,
  });

  it('reads today’s rows with a live session, for every role (the baseline)', async () => {
    for (const [name, authUserId] of Object.entries(people())) {
      const seen = await counts(authUserId);
      expect(total(seen), `${name} with a live session`).toBeGreaterThan(0);
    }
  });

  for (const state of ['ended', 'expired', 'malformed', 'none'] as const) {
    it(`reads zero rows from every table with a ${state} session, whoever holds it`, async () => {
      for (const [name, authUserId] of Object.entries(people())) {
        expect(await counts(authUserId, { session: state }), `${name} / ${state}`).toEqual(zeros());
      }
    });
  }

  it('reads nothing with a live session that belongs to somebody else', async () => {
    // A token carrying the session id of another person's device.
    const client = await pool.connect();
    try {
      await client.query('begin');
      const { rows: sessions } = await client.query<{ id: string }>(
        `insert into auth.sessions (id, user_id, aal) values (gen_random_uuid(), $1, 'aal1')
         returning id`,
        [world.employees.office_staff.authUserId],
      );
      await client.query('set local role authenticated');
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({
          sub: world.employees.owner_admin.authUserId,
          role: 'authenticated',
          aal: 'aal1',
          session_id: sessions[0]!.id,
        }),
      ]);
      const { rows } = await client.query<{ n: number }>(
        `select count(*)::int as n from public.sites`,
      );
      expect(rows[0]!.n).toBe(0);
    } finally {
      await client.query('rollback');
      client.release();
    }
  });
});

describe('an account with a second factor reads only at aal2', () => {
  it('reads nothing as the owner with a verified factor at aal1 — the password alone', async () => {
    const owner = world.employees.owner_admin.authUserId;
    expect(await counts(owner, { aal: 'aal1', prepare: enrolTotp(owner) })).toEqual(zeros());
  });

  it('reads what RLS allows as the owner with a verified factor at aal2', async () => {
    const owner = world.employees.owner_admin.authUserId;
    const plain = await counts(owner);
    const assured = await counts(owner, { aal: 'aal2', prepare: enrolTotp(owner) });
    expect(assured).toEqual(plain);
    expect(assured['charges']).toBeGreaterThan(0);
    expect(assured['audit_log']).toBeGreaterThanOrEqual(0);
  });

  it('reads as today as the owner with no factor at aal1, and with only an unverified one', async () => {
    const owner = world.employees.owner_admin.authUserId;
    const plain = await counts(owner, { aal: 'aal1' });
    expect(plain['charges']).toBeGreaterThan(0);
    expect(plain['sites']).toBeGreaterThan(0);
    expect(await counts(owner, { aal: 'aal1', prepare: enrolTotp(owner, 'unverified') })).toEqual(
      plain,
    );
  });

  it('leaves every other role as it was: aal1, no factor, the same rows', async () => {
    for (const authUserId of [
      world.employees.office_staff.authUserId,
      world.employees.technician.authUserId,
      world.tenantA.accountOwner.authUserId,
      world.tenantA.siteEmployee.authUserId,
    ]) {
      expect(await counts(authUserId, { aal: 'aal2' })).toEqual(
        await counts(authUserId, { aal: 'aal1' }),
      );
    }
  });
});

describe('the rule is where it must be', () => {
  it('stands in front of every permissive policy of authenticated, as a restrictive one', async () => {
    const { rows } = await pool.query<{ tablename: string; covered: boolean }>(
      `select t.tablename,
              exists (
                select 1 from pg_policies r
                 where r.schemaname = 'public' and r.tablename = t.tablename
                   and r.policyname = 'live_session_required'
                   and r.permissive = 'RESTRICTIVE'
                   and r.cmd = 'ALL'
                   and r.roles = array['authenticated']::name[]
                   and r.qual = '( SELECT auth_session_live_and_assured() AS auth_session_live_and_assured)'
              ) as covered
         from (select distinct tablename from pg_policies
                where schemaname = 'public' and permissive = 'PERMISSIVE'
                  and 'authenticated' = any (roles)) t
        order by 1`,
    );
    expect(rows.length).toBeGreaterThan(40);
    expect(rows.filter((row) => !row.covered).map((row) => row.tablename)).toEqual([]);
  });

  it('is a stable SECURITY DEFINER function with a pinned path, executable by authenticated alone', async () => {
    const { rows } = await pool.query<{
      volatile: string;
      definer: boolean;
      path: string | null;
      authenticated: boolean;
      anon: boolean;
      public_role: boolean;
    }>(
      `select p.provolatile as volatile, p.prosecdef as definer,
              array_to_string(p.proconfig, ',') as path,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') as authenticated,
              has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
              exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0) as public_role
         from pg_proc p where p.oid = 'public.auth_session_live_and_assured()'::regprocedure`,
    );
    expect(rows[0]).toEqual({
      volatile: 's',
      definer: true,
      path: 'search_path=pg_catalog, pg_temp',
      authenticated: true,
      anon: false,
      public_role: false,
    });
  });

  it('is asked once per statement (an InitPlan), not once per row', async () => {
    const owner = world.employees.owner_admin.authUserId;
    const plan = await asAuthUser(pool, owner, async (client) => {
      const { rows } = await client.query<{ 'QUERY PLAN': unknown }>(
        `explain (analyze, costs, verbose, format json)
         select t.id, t.status from public.tickets t where t.site_id = $1`,
        [world.tenantA.siteId],
      );
      const text = await client.query<{ 'QUERY PLAN': string }>(
        `explain (analyze, costs, verbose, timing off)
         select t.id, t.status from public.tickets t where t.site_id = $1`,
        [world.tenantA.siteId],
      );
      return {
        json: rows[0]!['QUERY PLAN'] as [{ Plan: PlanNode; 'Execution Time': number }],
        text: text.rows.map((row) => row['QUERY PLAN']).join('\n'),
      };
    });

    const nodes: PlanNode[] = [];
    const walk = (node: PlanNode) => {
      nodes.push(node);
      for (const child of node.Plans ?? []) walk(child);
    };
    walk(plan.json[0].Plan);
    const initPlans = nodes.filter(
      (node) =>
        node['Parent Relationship'] === 'InitPlan' &&
        JSON.stringify(node).includes('auth_session_live_and_assured'),
    );
    expect(initPlans).toHaveLength(1);
    expect(initPlans[0]!['Actual Loops']).toBe(1);

    const report = process.env['LIVE_SESSION_EXPLAIN'];
    if (report !== undefined && report !== '') writeFileSync(report, plan.text);
  });
});

interface PlanNode {
  'Node Type': string;
  'Parent Relationship'?: string;
  'Actual Loops'?: number;
  Output?: string[];
  Plans?: PlanNode[];
}
