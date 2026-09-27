import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import {
  sosBillableDuration,
  sosCallOutPrice,
  sosRateFor,
  sosArrivalCommitment,
  serviceWindowOf,
} from '@argaman/business-rules';

import { createTestApi, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import { createAuthUser, truncateAll } from '../helpers/factories.ts';

/**
 * The demonstration month (DECISIONS.md section 42, owner instruction part
 * G), loaded onto a database shaped like Staging: the seed's fictitious staff,
 * the owner's price list and the reference data the migrations ship.
 *
 * What it proves is that the rows the migration writes are the rows the
 * system would have written: every call priced by the one rate, the hour
 * cost computable, the quota spent through the ledger, and all of it hidden
 * by the switch. And that anywhere else, the migration writes nothing.
 */

const REPO_ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MIGRATION = path.join(
  REPO_ROOT,
  'supabase',
  'migrations',
  '20260927300100_demo_month_on_staging.sql',
);

const OWNER = '10000000-0000-4000-8000-000000000001';
const OFFICE = '10000000-0000-4000-8000-000000000002';
const HOTEL_SITE = 'de000002-0000-4000-8000-000000000005';
const PAYROLL_EXPENSE = 'de00000b-0000-4000-8000-000000000001';

let pool: Pool;
let api: TestApi;
const auth: Record<string, string> = {};

async function runMigration() {
  await pool.query(readFileSync(MIGRATION, 'utf8'));
}

async function stagingReferenceData() {
  const staff: [string, string, string][] = [
    [OWNER, 'owner_admin', 'ניר בעל העסק'],
    [OFFICE, 'office_staff', 'רונית משרד'],
    ['10000000-0000-4000-8000-000000000003', 'senior_technician', 'אבי טכנאי בכיר'],
    ['10000000-0000-4000-8000-000000000004', 'technician', 'משה טכנאי'],
    ['10000000-0000-4000-8000-000000000005', 'technician', 'דוד טכנאי'],
  ];
  for (const [id, role, name] of staff) {
    const authUserId = await createAuthUser(pool);
    auth[id] = authUserId;
    await pool.query(
      `insert into public.employees (id, auth_user_id, role, full_name) values ($1, $2, $3, $4)`,
      [id, authUserId, role, name],
    );
  }
  await pool.query(`
    insert into public.plan_templates
      (id, name, visits_per_month, hours_per_visit, monthly_price, sos_hourly_rate, is_active)
    values
      ('20000000-0000-4000-8000-000000000001', 'שירות בסיס', 2, 1.00, 1000.00, 400.00, true),
      ('20000000-0000-4000-8000-000000000002', 'שירות דו חודשי', 2, 2.00, 1600.00, 300.00, true),
      ('20000000-0000-4000-8000-000000000003', 'שירות שבועי', 4, 2.00, 2400.00, 250.00, true),
      ('20000000-0000-4000-8000-000000000004', 'שירות מקצועי', 4, 4.00, 4400.00, 200.00, true)`);
  await pool.query(`
    insert into public.expense_categories (name, default_cost_class, default_fixed_kind, is_payroll)
    values ('שכר', 'fixed', 'field_crew', true), ('רכב ודלק', 'fixed', 'field_crew', false),
           ('ציוד', 'fixed', 'field_crew', false), ('שכירות', 'fixed', 'overhead', false),
           ('ביטוח', 'fixed', 'overhead', false), ('תקשורת', 'fixed', 'overhead', false),
           ('אחר', 'fixed', 'overhead', false), ('חלקים וחומרים', 'direct', null, false),
           ('קבלני משנה', 'direct', null, false)`);
  await pool.query(`
    insert into public.maintenance_rate_tiers (code, name, max_items, quota_hours, sort_order)
    values ('א', 'תעריף א''', 5, 1.00, 1), ('ב', 'תעריף ב''', 2, 1.00, 2), ('ג', 'תעריף ג''', 1, 1.00, 3)`);
  await pool.query(`
    insert into public.sos_trigger_reasons (name, sort_order)
    values ('הפסקת חשמל', 1), ('תקלת מיזוג', 2), ('הפסקת קירור', 3), ('בית/חדר נעול', 4),
           ('הצפת מים/ביוב', 5)`);
  await pool.query(
    `insert into public.maintenance_surcharges (name, amount, sort_order) values ('פתיחת סתימת צנרת', 400.00, 1)`,
  );
}

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
  await truncateAll(pool);
});

afterAll(async () => {
  await pool.end();
});

describe('the demonstration month', () => {
  it('writes nothing on a database without the seed staff and the price list', async () => {
    await runMigration();
    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.customers where is_demo`,
    );
    expect(rows[0]!.n).toBe(0);
  });

  it('loads on Staging, every row flagged, and a second run changes nothing', async () => {
    await stagingReferenceData();
    await runMigration();

    const count = async (table: string) =>
      (
        await pool.query<{ all: number; demo: number }>(
          `select count(*)::int as all, count(*) filter (where is_demo)::int as demo from public.${table}`,
        )
      ).rows[0]!;
    const tables = [
      'customers',
      'sites',
      'site_plans',
      'site_contract_terms',
      'visits',
      'visit_assignments',
      'tickets',
      'ticket_status_history',
      'sos_requests',
      'sos_escalation_log',
      'time_overages',
      'overage_approvals',
      'charges',
      'payments',
      'credit_notes',
      'expenses',
      'leads',
      'lead_activities',
      'surcharge_applications',
      'quota_ledger_entries',
    ];
    const before: Record<string, number> = {};
    for (const table of tables) {
      const { all, demo } = await count(table);
      expect({ table, demo: demo > 0 }).toEqual({ table, demo: true });
      expect({ table, all }).toEqual({ table, all: demo });
      before[table] = all;
    }

    // All four plans of the price list are in use.
    const { rows: plans } = await pool.query<{ n: number }>(
      `select count(distinct based_on_template_id)::int as n from public.site_plans where is_demo`,
    );
    expect(plans[0]!.n).toBe(4);

    await runMigration();
    for (const table of tables) {
      expect({ table, all: (await count(table)).all }).toEqual({ table, all: before[table] });
    }
  });

  it('prices every call with the one rate, from arrival to departure', async () => {
    const { rows } = await pool.query<{
      id: string;
      requested_at: Date;
      commitment_starts_at: Date;
      technician_arrived_at: Date;
      technician_departed_at: Date;
      plan_rate: string;
      contract_rate: string | null;
      night_coverage: boolean | null;
      service_schedule: unknown;
      amount: string;
      vat_amount: string;
    }>(
      `select s.id, s.requested_at, s.commitment_starts_at, s.technician_arrived_at,
              s.technician_departed_at, p.sos_hourly_rate::text as plan_rate,
              t.agreed_sos_rate::text as contract_rate, t.night_coverage, t.service_schedule,
              c.amount::text as amount, c.vat_amount::text as vat_amount
         from public.sos_requests s
         join public.site_plans p on p.site_id = s.site_id and p.valid_to is null
         left join public.site_contract_terms t on t.id = s.contract_terms_id
         join public.charges c on c.charge_type = 'sos' and c.source_id = s.id
        where s.is_demo`,
    );
    expect(rows).toHaveLength(7);

    for (const row of rows) {
      const rate = sosRateFor({ contractRate: row.contract_rate, planRate: row.plan_rate });
      const duration = sosBillableDuration({
        arrivedAt: row.technician_arrived_at,
        departedAt: row.technician_departed_at,
      });
      const price = sosCallOutPrice({ durationMs: duration!, rate: rate?.rate ?? null });
      expect(price.ok).toBe(true);
      if (!price.ok) continue;
      expect({ id: row.id, amount: row.amount }).toEqual({ id: row.id, amount: price.amount });
      expect(Number(row.vat_amount)).toBeCloseTo(Number(price.amount) * 0.18, 2);

      // The commitment starts where the one function says it does.
      const window = serviceWindowOf(
        row.night_coverage === null
          ? null
          : ({
              service_schedule: row.service_schedule,
              night_coverage: row.night_coverage,
            } as Parameters<typeof serviceWindowOf>[0]),
      );
      const commitment = sosArrivalCommitment(row.requested_at, window);
      expect({ id: row.id, start: row.commitment_starts_at.toISOString() }).toEqual({
        id: row.id,
        start: commitment.commitmentStart.toISOString(),
      });
    }

    // The six prices the owner fixed, among them the agreed 500 at night.
    expect(rows.map((row) => row.amount).sort()).toEqual(
      ['1000.00', '250.00', '300.00', '375.00', '450.00', '533.33', '750.00'].sort(),
    );
  });

  it('gives the owner a technician hour cost for the month, and none once the switch is off', async () => {
    const owner = auth[OWNER]!;
    const cost = expectData<{
      computed: { status: string; amount: string | null };
      derivation: { field_crew_total: string; field_crew_expense_count: number };
    }>(await api.get('/technician-hour-cost?month=2026-09', { as: owner }));
    expect(cost.computed.status).toBe('computed');
    // 11,690.00 over 50 h 55 m: the corrected fuel receipt counts once, at 450.
    expect(cost.derivation.field_crew_total).toBe('11690.00');
    expect(cost.derivation.field_crew_expense_count).toBe(6);
    expect(Number(cost.computed.amount)).toBeCloseTo(229.59, 1);

    expectData(await api.patch('/me/preferences', { show_demo_data: false }, { as: owner }));
    const hidden = expectData<{ computed: { status: string } }>(
      await api.get('/technician-hour-cost?month=2026-09', { as: owner }),
    );
    expect(hidden.computed.status).toBe('insufficient_data');
    const customers = expectData<{ items: unknown[] }>(await api.get('/customers', { as: owner }));
    expect(customers.items).toHaveLength(0);
    expectData(await api.patch('/me/preferences', { show_demo_data: true }, { as: owner }));
  });

  it('spends the hotel quota through the ledger: 945 of 960 minutes', async () => {
    const quota = expectData<{
      granted_minutes: number;
      used_minutes: number;
      remaining_minutes: number;
    }>(await api.get(`/sites/${HOTEL_SITE}/quota?period=2026-09-01`, { as: auth[OWNER]! }));
    expect(quota).toMatchObject({ granted_minutes: 960, used_minutes: 945, remaining_minutes: 15 });
  });

  it('keeps the salary from the office, in the list and by its id', async () => {
    const office = auth[OFFICE]!;
    const list = expectData<{ items: { id: string }[] }>(
      await api.get('/expenses?limit=200', { as: office }),
    );
    expect(list.items.length).toBeGreaterThan(0);
    expect(list.items.map((row) => row.id)).not.toContain(PAYROLL_EXPENSE);
    const direct = await api.get(`/expenses/${PAYROLL_EXPENSE}`, { as: office });
    expect(direct.status).toBe(404);
  });
});
