import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { REPO_ROOT, SEED_SQL, createPool } from '../helpers/database.ts';
import { truncateAll } from '../helpers/factories.ts';

/**
 * Migration 20260925100200: the price list, a site's terms and test data kept
 * apart on a database the old seed built (owner instruction, 2026-09-24).
 *
 * Staging's state is rebuilt here: today's seed, then the four seed plans put
 * back on the invented terms they were created with — which is what Staging
 * holds, because the seed never re-runs on a database already in use.
 */

const FROZEN_MIGRATION = path.join(
  REPO_ROOT,
  'supabase',
  'migrations',
  '20260925100300_staging_frozen_test_site.sql',
);

const MIGRATION = path.join(
  REPO_ROOT,
  'supabase',
  'migrations',
  '20260925100200_staging_catalog_layers_and_test_sites.sql',
);

let pool: Pool;
let seedSql: string;
let migrationSql: string;
let frozenSql: string;

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  seedSql = await readFile(SEED_SQL, 'utf8');
  migrationSql = await readFile(MIGRATION, 'utf8');
  frozenSql = await readFile(FROZEN_MIGRATION, 'utf8');
});

afterAll(async () => {
  await truncateAll(pool);
  await pool.end();
});

async function stagingAsItWas(): Promise<void> {
  await truncateAll(pool);
  await pool.query(seedSql);
  await pool.query(`
    update public.site_plans set based_on_template_id = '20000000-0000-4000-8000-000000000003',
           visits_per_month = 4, hours_per_visit = 3.00, monthly_price = 3200.00, sos_hourly_rate = 300.00
     where id in ('60000000-0000-4000-8000-000000000001', '60000000-0000-4000-8000-000000000003');
    update public.site_plans set based_on_template_id = '20000000-0000-4000-8000-000000000002',
           visits_per_month = 2, hours_per_visit = 3.00, monthly_price = 1700.00, sos_hourly_rate = 400.00
     where id = '60000000-0000-4000-8000-000000000002';
    update public.site_plans set based_on_template_id = '20000000-0000-4000-8000-000000000002',
           hours_per_visit = 3.00, monthly_price = 850.00, sos_hourly_rate = 400.00
     where id = '60000000-0000-4000-8000-000000000004';
  `);
}

async function plans() {
  const { rows } = await pool.query<{
    id: string;
    template: string | null;
    price: string;
    valid_from: string;
    valid_to: string | null;
  }>(
    `select p.id, t.name as template, p.monthly_price::text as price,
            p.valid_from::text as valid_from, p.valid_to::text as valid_to
       from public.site_plans p left join public.plan_templates t on t.id = p.based_on_template_id
      order by p.id`,
  );
  return rows;
}

describe('the layers migration, on Staging as the old seed left it', () => {
  beforeEach(stagingAsItWas);

  it('points the old plans at the invented packages again, inactive and named as test data', async () => {
    await pool.query(migrationSql);

    const byId = new Map((await plans()).map((row) => [row.id, row]));
    expect(byId.get('60000000-0000-4000-8000-000000000001')).toMatchObject({
      template: 'נתוני בדיקה: מורחב (מחירון שבוטל)',
      price: '3200.00',
    });
    expect(byId.get('60000000-0000-4000-8000-000000000004')).toMatchObject({
      template: 'נתוני בדיקה: סטנדרט (מחירון שבוטל)',
      price: '850.00',
    });

    const { rows } = await pool.query<{ active: number; inactive: number }>(
      `select count(*) filter (where is_active)::int as active,
              count(*) filter (where not is_active)::int as inactive
         from public.plan_templates`,
    );
    // The approved price list stays the only thing offered.
    expect(rows[0]).toEqual({ active: 4, inactive: 4 });
  });

  it('moves the two 3,200 test sites to the real weekly package from 1.10.2026, keeping history', async () => {
    await pool.query(migrationSql);

    const byId = new Map((await plans()).map((row) => [row.id, row]));
    expect(byId.get('60000000-0000-4000-8000-000000000001')).toMatchObject({
      price: '3200.00',
      valid_to: '2026-10-01',
    });
    expect(byId.get('61000000-0000-4000-8000-000000000001')).toMatchObject({
      template: 'שירות שבועי',
      price: '2400.00',
      valid_from: '2026-10-01',
      valid_to: null,
    });
    expect(byId.get('61000000-0000-4000-8000-000000000003')).toMatchObject({
      template: 'שירות שבועי',
      price: '2400.00',
    });

    const { rows } = await pool.query<{ duration: number }>(
      `select duration_minutes as duration from public.recurring_visit_patterns
        where site_plan_id = '61000000-0000-4000-8000-000000000001'`,
    );
    expect(rows).toEqual([{ duration: 120 }]);
  });

  it('marks the seed customers as test data, once', async () => {
    await pool.query(migrationSql);
    await pool.query(migrationSql);

    const { rows } = await pool.query<{ notes: string }>(
      `select notes from public.customers order by id`,
    );
    for (const row of rows) {
      expect(row.notes.match(/נתוני בדיקה/g)).toHaveLength(1);
    }
  });

  it('is a no-op the second time', async () => {
    await pool.query(migrationSql);
    const once = await plans();
    await pool.query(migrationSql);
    expect(await plans()).toEqual(once);
  });
});

describe('the frozen test site, after the layers migration', () => {
  beforeEach(stagingAsItWas);

  it('moves to a freeze derived from the real two-visit package, keeping history', async () => {
    await pool.query(migrationSql);
    await pool.query(frozenSql);

    const byId = new Map((await plans()).map((row) => [row.id, row]));
    expect(byId.get('60000000-0000-4000-8000-000000000004')).toMatchObject({
      price: '850.00',
      valid_to: '2026-10-01',
    });
    expect(byId.get('61000000-0000-4000-8000-000000000004')).toMatchObject({
      template: 'שירות דו חודשי',
      price: '800.00',
      valid_from: '2026-10-01',
      valid_to: null,
    });

    const { rows } = await pool.query<{ plan_type: string; min: number; sos: string }>(
      `select plan_type::text as plan_type, min_visits_guaranteed as min, sos_hourly_rate::text as sos
         from public.site_plans where id = '61000000-0000-4000-8000-000000000004'`,
    );
    expect(rows[0]).toEqual({ plan_type: 'frozen', min: 2, sos: '300.00' });

    // Twice is the same as once.
    await pool.query(frozenSql);
    expect((await plans()).filter((row) => row.id.startsWith('61000000')).length).toBe(3);
  });

  it('changes nothing on a fresh seed', async () => {
    await truncateAll(pool);
    await pool.query(seedSql);
    const before = await plans();
    await pool.query(frozenSql);
    expect(await plans()).toEqual(before);
  });
});

describe('the layers migration, anywhere else', () => {
  it('changes nothing on a database seeded with the real price list', async () => {
    await truncateAll(pool);
    await pool.query(seedSql);
    const before = await plans();

    await pool.query(migrationSql);

    expect(await plans()).toEqual(before);
    const { rows } = await pool.query<{ count: number }>(
      `select count(*)::int as count from public.plan_templates where not is_active`,
    );
    expect(rows[0]!.count).toBe(0);
  });
});
