import { readFile } from 'node:fs/promises';

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { SEED_SQL, createPool } from '../helpers/database.ts';
import { truncateAll } from '../helpers/factories.ts';

/**
 * The seed script is what a developer's local database and the staging
 * environment are built from, so it is worth as much as the migrations. A seed
 * that has silently stopped applying leaves everyone testing against an empty
 * database and noticing much later.
 *
 * It is also asserted to be idempotent: `supabase db reset` runs it after every
 * schema change, and a seed that duplicates on a second run corrupts the very
 * environment it exists to set up.
 */
let pool: Pool;
let seedSql: string;

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  seedSql = await readFile(SEED_SQL, 'utf8');
  await truncateAll(pool);
  await pool.query(seedSql);
});

afterAll(async () => {
  await truncateAll(pool);
  await pool.end();
});

describe('seed data', () => {
  it('creates one employee per role', async () => {
    const { rows } = await pool.query<{ role: string; count: string }>(
      `select role::text as role, count(*) as count from public.employees group by role order by role`,
    );
    const byRole = Object.fromEntries(rows.map((row) => [row.role, Number(row.count)]));
    expect(byRole['owner_admin']).toBe(1);
    expect(byRole['office_staff']).toBe(1);
    expect(byRole['senior_technician']).toBe(1);
    expect(byRole['technician']).toBe(2);
  });

  it('creates two separate customers, which is what cross-tenant tests need', async () => {
    const { rows } = await pool.query<{ count: string }>(
      `select count(*) as count from public.customers`,
    );
    expect(Number(rows[0]!.count)).toBe(2);
  });

  it("offers the business's own four packages, at the owner's price list", async () => {
    // DECISIONS.md §29. The earlier seed invented four packages the business
    // never sold, and a Staging charge of 3,200 came from one of them.
    const { rows } = await pool.query<{
      name: string;
      visits_per_month: number;
      hours_per_visit: string;
      monthly_price: string;
      sos_hourly_rate: string;
    }>(
      `select name, visits_per_month, hours_per_visit::text as hours_per_visit,
              monthly_price::text as monthly_price, sos_hourly_rate::text as sos_hourly_rate
         from public.plan_templates where deleted_at is null order by monthly_price`,
    );
    expect(rows).toEqual([
      {
        name: 'שירות בסיס',
        visits_per_month: 2,
        hours_per_visit: '1.00',
        monthly_price: '1000.00',
        sos_hourly_rate: '400.00',
      },
      {
        name: 'שירות דו חודשי',
        visits_per_month: 2,
        hours_per_visit: '2.00',
        monthly_price: '1600.00',
        sos_hourly_rate: '300.00',
      },
      {
        name: 'שירות שבועי',
        visits_per_month: 4,
        hours_per_visit: '2.00',
        monthly_price: '2400.00',
        sos_hourly_rate: '250.00',
      },
      {
        name: 'שירות מקצועי',
        visits_per_month: 4,
        hours_per_visit: '4.00',
        monthly_price: '4400.00',
        sos_hourly_rate: '200.00',
      },
    ]);
  });

  it('gives every site exactly one current plan version', async () => {
    const { rows } = await pool.query<{ site_id: string; current_versions: string }>(
      `select s.id as site_id, count(p.id) filter (where p.valid_to is null) as current_versions
         from public.sites s
         left join public.site_plans p on p.site_id = s.id
        group by s.id`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(Number(row.current_versions)).toBe(1);
    }
  });

  it('leaves a closed previous version behind on the upgraded site', async () => {
    const { rows } = await pool.query<{ count: string }>(
      `select count(*) as count from public.site_plans where valid_to is not null`,
    );
    expect(Number(rows[0]!.count)).toBeGreaterThanOrEqual(1);
  });

  it('gives a site_employee access to their own site and to nothing else', async () => {
    const { rows } = await pool.query<{ customer_id: string; site_customer_id: string }>(
      `select cu.customer_id, s.customer_id as site_customer_id
         from public.customer_user_site_access a
         join public.customer_users cu on cu.id = a.customer_user_id
         join public.sites s on s.id = a.site_id`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.site_customer_id).toBe(row.customer_id);
    }
  });

  it('seeds a visit for today so the technician day view is not empty', async () => {
    const { rows } = await pool.query<{ count: string }>(
      `select count(*) as count
         from public.visits v
         join public.visit_assignments a on a.visit_id = v.id
        where v.scheduled_date = current_date`,
    );
    expect(Number(rows[0]!.count)).toBeGreaterThanOrEqual(1);
  });

  it('creates an auth identity for every application user', async () => {
    const { rows } = await pool.query<{ missing: string }>(
      `select count(*) as missing from (
         select auth_user_id from public.employees
         union all
         select auth_user_id from public.customer_users
       ) ids
       where not exists (select 1 from auth.users u where u.id = ids.auth_user_id)`,
    );
    expect(Number(rows[0]!.missing)).toBe(0);
  });

  it('runs a second time without duplicating anything', async () => {
    const before = await pool.query<{ count: string }>(
      `select (select count(*) from public.customers)
            + (select count(*) from public.sites)
            + (select count(*) from public.employees)
            + (select count(*) from public.site_plans)
            + (select count(*) from public.visits)
            + (select count(*) from public.tickets) as count`,
    );
    await pool.query(seedSql);
    const after = await pool.query<{ count: string }>(
      `select (select count(*) from public.customers)
            + (select count(*) from public.sites)
            + (select count(*) from public.employees)
            + (select count(*) from public.site_plans)
            + (select count(*) from public.visits)
            + (select count(*) from public.tickets) as count`,
    );
    expect(after.rows[0]!.count).toBe(before.rows[0]!.count);
  });
});
