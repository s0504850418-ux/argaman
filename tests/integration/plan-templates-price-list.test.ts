import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { REPO_ROOT, createPool } from '../helpers/database.ts';
import { truncateAll } from '../helpers/factories.ts';

/**
 * The data migration that puts the owner's price list on a database the old
 * seed built (DECISIONS.md §29).
 *
 * Staging was seeded with four invented packages, and `on conflict do nothing`
 * means a corrected seed can never reach it. The migration rewrites those four
 * rows — and only while they still carry the invented name, so a template
 * management has since edited is left as management left it, and a database
 * the seed never touched (Production) is not touched at all.
 */

const MIGRATION = path.join(
  REPO_ROOT,
  'supabase',
  'migrations',
  '20260924100000_plan_templates_real_price_list.sql',
);

let pool: Pool;
let migrationSql: string;

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  migrationSql = await readFile(MIGRATION, 'utf8');
});

afterAll(async () => {
  await truncateAll(pool);
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  // The rows exactly as the old seed wrote them.
  await pool.query(
    `insert into public.plan_templates
       (id, name, visits_per_month, hours_per_visit, monthly_price, sos_hourly_rate)
     values
       ('20000000-0000-4000-8000-000000000001', 'בסיסי', 1, 3.00, 900.00, 400.00),
       ('20000000-0000-4000-8000-000000000002', 'סטנדרט', 2, 3.00, 1700.00, 400.00),
       ('20000000-0000-4000-8000-000000000003', 'מורחב', 4, 3.00, 3200.00, 300.00),
       ('20000000-0000-4000-8000-000000000004', 'פרימיום', 8, 4.00, 6000.00, 200.00)`,
  );
});

async function catalog(): Promise<string[]> {
  const { rows } = await pool.query<{ line: string }>(
    `select concat_ws(' ', name, visits_per_month, hours_per_visit, monthly_price,
                      sos_hourly_rate) as line
       from public.plan_templates order by id`,
  );
  return rows.map((row) => row.line);
}

describe('the price-list migration', () => {
  it('turns the four invented packages into the four the business sells', async () => {
    await pool.query(migrationSql);

    expect(await catalog()).toEqual([
      'שירות בסיס 2 1.00 1000.00 400.00',
      'שירות דו חודשי 2 2.00 1600.00 300.00',
      'שירות שבועי 4 2.00 2400.00 250.00',
      'שירות מקצועי 4 4.00 4400.00 200.00',
    ]);
  });

  it('leaves a template management has already renamed exactly as it is', async () => {
    await pool.query(
      `update public.plan_templates set name = 'מסלול שלי', monthly_price = 1234.00
        where id = '20000000-0000-4000-8000-000000000003'`,
    );

    await pool.query(migrationSql);

    expect((await catalog())[2]).toBe('מסלול שלי 4 3.00 1234.00 300.00');
  });

  it('is a no-op the second time, and on a catalog the seed never wrote', async () => {
    await pool.query(migrationSql);
    const once = await catalog();
    await pool.query(migrationSql);
    expect(await catalog()).toEqual(once);

    await truncateAll(pool);
    await pool.query(migrationSql);
    expect(await catalog()).toEqual([]);
  });
});
