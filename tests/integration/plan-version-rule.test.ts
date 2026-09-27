import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import {
  isInEffectDuring,
  periodOfRow,
  versionInEffectAt,
  versionInEffectOn,
} from '@argaman/business-rules';
import { businessDateSql, inEffectDuringSql, inEffectOnSql } from '@argaman/server-core';

import { createTestApi, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * One rule for the plan version in effect (release-gates round, 2026-09-27).
 *
 * Staging's "מאפיית הבוקר — טלביה" holds 3,200 a month (4 visits x 3 h) from
 * 01.03.2026 to 01.10.2026 and 2,400 (4 x 2 h) from 01.10.2026, open-ended. On
 * 27.09 the site card called the October version "current" — it picked the row
 * whose valid_to is null — while the September quota on the same screen, which
 * asked by date, was right.
 *
 * Here every endpoint a screen reads the plan from is asked at the same
 * instant, through the real API with the clock injected, and they must all
 * name the same version: the plan (the site card and the plan screen), the
 * same endpoint as the account owner (the customer portal), the quota, the
 * contract terms, and the expected billing. At 23:59:59 on 30.09 in Israel
 * (20:59:59Z — the UTC date is the 30th) it is the old version; one second
 * later, at midnight in Israel (21:00:00Z — the UTC date is still the 30th),
 * it is the new one.
 */

const T27 = new Date('2026-09-27T09:00:00.000Z');
const LAST_SECOND_OLD = new Date('2026-09-30T20:59:59.000Z');
const FIRST_SECOND_NEW = new Date('2026-09-30T21:00:00.000Z');

interface PlanRow {
  id: string;
  status: string;
  monthly_price: string;
  hours_per_visit: string;
  valid_from: string;
  valid_to: string | null;
}

interface PlanData {
  business_date: string;
  current: PlanRow | null;
  upcoming: PlanRow | null;
  history: PlanRow[];
  patterns: { id: string; day_of_week: number }[];
}

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteId: string;
let oldPlan: string;
let newPlan: string;
let oldTerms: string;
let newTerms: string;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  owner = await createEmployee(pool, 'owner_admin');
  office = await createEmployee(pool, 'office_staff');
  const customerId = await createCustomer(pool, 'מאפיית הבוקר');
  siteId = await createSite(pool, customerId, 'טלביה');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');

  oldPlan = await createSitePlan(pool, siteId, owner.employeeId, {
    validFrom: '2026-03-01',
    validTo: '2026-10-01',
    monthlyPrice: '3200.00',
    visitsPerMonth: 4,
    sosHourlyRate: '300.00',
  });
  newPlan = await createSitePlan(pool, siteId, owner.employeeId, {
    validFrom: '2026-10-01',
    monthlyPrice: '2400.00',
    visitsPerMonth: 4,
    sosHourlyRate: '250.00',
  });
  await pool.query(`update public.site_plans set hours_per_visit = 2.00 where id = $1`, [newPlan]);

  // A weekly rhythm on each version: Sunday on the old one, Tuesday on the new.
  for (const [planId, day] of [
    [oldPlan, 0],
    [newPlan, 2],
  ] as const) {
    await pool.query(
      `insert into public.recurring_visit_patterns
         (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes, anchor_date)
       values ($1, 'weekly', $2, '08:00', 120, '2026-03-01')`,
      [planId, day],
    );
  }

  const terms = async (validFrom: string, validTo: string | null, rate: string) =>
    (
      await pool.query<{ id: string }>(
        `insert into public.site_contract_terms
           (site_id, agreed_sos_rate, valid_from, valid_to, created_by_employee_id)
         values ($1, $2, $3::date, $4::date, $5) returning id`,
        [siteId, rate, validFrom, validTo, owner.employeeId],
      )
    ).rows[0]!.id;
  oldTerms = await terms('2026-03-01', '2026-10-01', '500.00');
  newTerms = await terms('2026-10-01', null, '450.00');
});

const planAs = async (as: string, now: Date) =>
  expectData<PlanData>(await api.get(`/sites/${siteId}/plan`, { as, now }));

const quotaAs = async (as: string, now: Date) =>
  expectData<{ period_start: string; plan: { id: string } | null; granted_minutes: number | null }>(
    await api.get(`/sites/${siteId}/quota`, { as, now }),
  );

/** What every endpoint says about the version in effect at `now`. */
async function everyReading(now: Date) {
  const staffPlan = await planAs(office.authUserId, now);
  const portalPlan = await planAs(accountOwner.authUserId, now);
  const quota = await quotaAs(office.authUserId, now);
  const portalQuota = await quotaAs(accountOwner.authUserId, now);
  const terms = expectData<{
    current: { id: string; status: string } | null;
    upcoming: { id: string } | null;
    versions: { id: string; status: string }[];
  }>(await api.get(`/sites/${siteId}/contract-terms`, { as: owner.authUserId, now }));
  const dashboard = expectData<{
    expected_billing: {
      as_of: string;
      by_site: { plan_id: string }[];
      next_period: { period_start: string; monthly_total: string; by_site: { plan_id: string }[] };
    };
  }>(await api.get('/financial-dashboard', { as: owner.authUserId, now }));
  return { staffPlan, portalPlan, quota, portalQuota, terms, dashboard };
}

describe('every endpoint names the same version', () => {
  it('on 27.09: the September version is current, the October one upcoming', async () => {
    const r = await everyReading(T27);

    expect(r.staffPlan.business_date).toBe('2026-09-27');
    expect(r.staffPlan.current?.id).toBe(oldPlan);
    expect(r.staffPlan.current?.status).toBe('in_effect');
    expect(r.staffPlan.upcoming?.id).toBe(newPlan);
    expect(r.staffPlan.upcoming?.status).toBe('upcoming');
    // The open-ended row is the upcoming one, not the current one.
    expect(r.staffPlan.history.find((row) => row.valid_to === null)?.id).toBe(newPlan);
    // The weekly rhythm shown is the version in force: Sunday.
    expect(r.staffPlan.patterns.map((pattern) => pattern.day_of_week)).toEqual([0]);

    expect(r.portalPlan.current?.id).toBe(oldPlan);
    expect(r.portalPlan.upcoming?.id).toBe(newPlan);

    expect(r.quota).toMatchObject({ period_start: '2026-09-01', plan: { id: oldPlan } });
    expect(r.quota.granted_minutes).toBe(4 * 180);
    expect(r.portalQuota.plan?.id).toBe(oldPlan);

    expect(r.terms.current?.id).toBe(oldTerms);
    expect(r.terms.upcoming?.id).toBe(newTerms);
    expect(r.terms.versions.map((version) => [version.id, version.status])).toEqual([
      [newTerms, 'upcoming'],
      [oldTerms, 'in_effect'],
    ]);

    // The plans in force today, and what the run on 01.10 will issue.
    expect(r.dashboard.expected_billing.by_site.map((row) => row.plan_id)).toEqual([oldPlan]);
    expect(r.dashboard.expected_billing.next_period).toMatchObject({
      period_start: '2026-10-01',
      monthly_total: '2400.00',
    });
    expect(r.dashboard.expected_billing.next_period.by_site.map((row) => row.plan_id)).toEqual([
      newPlan,
    ]);
  });

  it('at 2026-09-30T20:59:59Z (23:59:59 on 30.09 in Israel): the old version, everywhere', async () => {
    const expected = versionInEffectAt(
      [
        { id: oldPlan, valid_from: '2026-03-01', valid_to: '2026-10-01' },
        { id: newPlan, valid_from: '2026-10-01', valid_to: null },
      ],
      LAST_SECOND_OLD,
      periodOfRow,
    );
    expect(expected?.id).toBe(oldPlan);

    const r = await everyReading(LAST_SECOND_OLD);
    expect(r.staffPlan.business_date).toBe('2026-09-30');
    expect(r.staffPlan.current?.id).toBe(oldPlan);
    expect(r.portalPlan.current?.id).toBe(oldPlan);
    expect(r.quota.plan?.id).toBe(oldPlan);
    expect(r.quota.granted_minutes).toBe(4 * 180);
    expect(r.portalQuota.plan?.id).toBe(oldPlan);
    expect(r.terms.current?.id).toBe(oldTerms);
    expect(r.dashboard.expected_billing.as_of).toBe('2026-09-30');
    expect(r.dashboard.expected_billing.by_site.map((row) => row.plan_id)).toEqual([oldPlan]);
  });

  it('at 2026-09-30T21:00:00Z (midnight on 01.10 in Israel, still the 30th in UTC): the new version, everywhere', async () => {
    const r = await everyReading(FIRST_SECOND_NEW);
    expect(r.staffPlan.business_date).toBe('2026-10-01');
    expect(r.staffPlan.current?.id).toBe(newPlan);
    expect(r.staffPlan.current?.status).toBe('in_effect');
    expect(r.staffPlan.upcoming).toBeNull();
    expect(r.staffPlan.history.find((row) => row.id === oldPlan)?.status).toBe('ended');
    expect(r.staffPlan.patterns.map((pattern) => pattern.day_of_week)).toEqual([2]);
    expect(r.portalPlan.current?.id).toBe(newPlan);
    expect(r.quota).toMatchObject({ period_start: '2026-10-01', plan: { id: newPlan } });
    expect(r.quota.granted_minutes).toBe(4 * 120);
    expect(r.portalQuota.plan?.id).toBe(newPlan);
    expect(r.terms.current?.id).toBe(newTerms);
    expect(r.terms.upcoming).toBeNull();
    expect(r.dashboard.expected_billing.as_of).toBe('2026-10-01');
    expect(r.dashboard.expected_billing.by_site.map((row) => row.plan_id)).toEqual([newPlan]);
  });
});

describe('a change agreed while another is on notice', () => {
  it('follows the latest version, and the version in force is untouched', async () => {
    // On 27.09 the office agrees a further upgrade from 01.11: it follows the
    // October version (4 x 2 h), which it is checked against and closes.
    const response = await api.post(
      `/sites/${siteId}/plan/change`,
      {
        visits_per_month: 4,
        hours_per_visit: '3.00',
        monthly_price: '3000.00',
        valid_from: '2026-11-01',
        change_reason: 'שדרוג',
      },
      { as: office.authUserId, now: T27 },
    );
    expect(response.status).toBe(201);

    const plan = await planAs(office.authUserId, T27);
    expect(plan.current?.id).toBe(oldPlan);
    expect(plan.upcoming?.id).toBe(newPlan);
    expect(plan.history.map((row) => [row.valid_from, row.valid_to, row.status])).toEqual([
      ['2026-11-01', null, 'upcoming'],
      ['2026-10-01', '2026-11-01', 'upcoming'],
      ['2026-03-01', '2026-10-01', 'in_effect'],
    ]);
  });
});

describe('the SQL shape of the rule agrees with the TypeScript rule', () => {
  const DAYS = ['2026-02-28', '2026-03-01', '2026-09-27', '2026-09-30', '2026-10-01', '2027-01-01'];

  it('picks the same version on every day around the boundary', async () => {
    const { rows: versions } = await pool.query<{
      id: string;
      valid_from: string;
      valid_to: string | null;
    }>(
      `select id, valid_from::text as valid_from, valid_to::text as valid_to
          from public.site_plans where site_id = $1`,
      [siteId],
    );

    for (const day of DAYS) {
      const { rows } = await pool.query<{ id: string }>(
        `select p.id from public.site_plans p where p.site_id = $1 and ${inEffectOnSql('p', '$2::date')}`,
        [siteId, day],
      );
      expect(
        rows.map((row) => row.id),
        day,
      ).toEqual([versionInEffectOn(versions, day, periodOfRow)?.id].filter(Boolean));
    }
  });

  it('asks a range the same way', async () => {
    const ranges: [string, string][] = [
      ['2026-09-01', '2026-09-30'],
      ['2026-09-30', '2026-10-01'],
      ['2026-10-01', '2026-10-31'],
      ['2026-01-01', '2026-02-28'],
    ];
    const { rows: versions } = await pool.query<{
      id: string;
      valid_from: string;
      valid_to: string | null;
    }>(
      `select id, valid_from::text as valid_from, valid_to::text as valid_to
          from public.site_plans where site_id = $1`,
      [siteId],
    );

    for (const [from, to] of ranges) {
      const { rows } = await pool.query<{ id: string }>(
        `select p.id from public.site_plans p
          where p.site_id = $1 and ${inEffectDuringSql('p', '$2::date', '$3::date')}
          order by p.valid_from`,
        [siteId, from, to],
      );
      const expected = versions
        .filter((version) => isInEffectDuring(periodOfRow(version), from, to))
        .sort((a, b) => (a.valid_from < b.valid_from ? -1 : 1))
        .map((version) => version.id);
      expect(
        rows.map((row) => row.id),
        `${from}..${to}`,
      ).toEqual(expected);
    }
  });

  it('reads an instant by its Israeli date', async () => {
    const { rows } = await pool.query<{ before: string; after: string }>(
      `select ${businessDateSql('$1::timestamptz')}::text as before,
              ${businessDateSql('$2::timestamptz')}::text as after`,
      [LAST_SECOND_OLD.toISOString(), FIRST_SECOND_NEW.toISOString()],
    );
    expect(rows[0]).toEqual({ before: '2026-09-30', after: '2026-10-01' });
  });
});
