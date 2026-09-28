import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { generateVisitsForPlan } from '@argaman/server-core';

import { createTestApi, errorCode, expectData, pgDatabase } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  createTicket,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * "ארכוב לקוח" and "החזרה מהארכיון" (owner instruction, round 2a item 4,
 * 2026-09-29): `PATCH /customers/:id` with `archived`.
 *
 * Archiving is `sites` (D), management alone. It moves the customer and its
 * sites to `cancelled` and cancels their scheduled visits from today on with
 * the reason; nothing is deleted, and the past, the charges and the tickets
 * stay as they were. A cancelled site is not billed for a new month.
 * Restoring moves them back to `active` and generates the rolling schedule
 * again.
 */

interface CustomerShape {
  id: string;
  status: string;
  archived_at: string | null;
  archived_reason: string | null;
  archived_by_name: string | null;
  sites_cancelled?: number;
  visits_cancelled?: number;
  sites_restored?: number;
  visits_created?: number;
}

/** Tuesday 10 March 2026, 10:00 in Jerusalem: "today" is 2026-03-10. */
const NOW = new Date('2026-03-10T08:00:00.000Z');
const REASON = 'הלקוח עבר לספק אחר';

let pool: Pool;
let api: TestApi;

let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let customerA: string;
let siteA1: string;
let siteA2: string;
let planA1: string;
let customerB: string;
let siteB1: string;
let planB1: string;

async function statusOf(table: 'customers' | 'sites', id: string): Promise<string> {
  const { rows } = await pool.query<{ status: string }>(
    `select status::text as status from public.${table} where id = $1`,
    [id],
  );
  return rows[0]!.status;
}

async function visit(id: string): Promise<{ status: string; cancelled_reason: string | null }> {
  const { rows } = await pool.query<{ status: string; cancelled_reason: string | null }>(
    `select status::text as status, cancelled_reason from public.visits where id = $1`,
    [id],
  );
  return rows[0]!;
}

async function archive(as: string, reason: string | null = REASON) {
  return api.patch(
    `/customers/${customerA}`,
    { archived: true, archive_reason: reason },
    { as, now: NOW },
  );
}

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  owner = await createEmployee(pool, 'owner_admin', { fullName: 'בעלים' });
  office = await createEmployee(pool, 'office_staff');
  senior = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician', { fullName: 'טכנאי קבוע' });

  customerA = await createCustomer(pool, 'Alpha Foods');
  siteA1 = await createSite(pool, customerA, 'Alpha North');
  siteA2 = await createSite(pool, customerA, 'Alpha South');
  customerB = await createCustomer(pool, 'Beta Bakery');
  siteB1 = await createSite(pool, customerB, 'Beta Main');

  planA1 = await createSitePlan(pool, siteA1, owner.employeeId);
  await createSitePlan(pool, siteA2, owner.employeeId);
  planB1 = await createSitePlan(pool, siteB1, owner.employeeId);

  // Tuesdays, from the 3rd of March: what a restore generates from.
  await pool.query(
    `insert into public.recurring_visit_patterns
       (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes,
        anchor_date, interval_days, active)
     values ($1, 'weekly', 2, '09:00', 180, '2026-03-03', null, true)`,
    [planA1],
  );
  await pool.query(`update public.sites set default_technician_id = $2 where id = $1`, [
    siteA1,
    technician.employeeId,
  ]);
});

describe('archiving a customer', () => {
  it('cancels the customer, its sites and their visits from today on, and nothing else', async () => {
    const pastDone = await createVisit(pool, siteA1, planA1, {
      scheduledDate: '2026-03-03',
      status: 'completed',
    });
    const today = await createVisit(pool, siteA1, planA1, { scheduledDate: '2026-03-10' });
    const inProgress = await createVisit(pool, siteA1, planA1, {
      scheduledDate: '2026-03-10',
      status: 'in_progress',
    });
    const future = await createVisit(pool, siteA1, planA1, { scheduledDate: '2026-03-17' });
    const otherCustomers = await createVisit(pool, siteB1, planB1, {
      scheduledDate: '2026-03-17',
    });
    const ticket = await createTicket(pool, siteA1, {
      visitId: future,
      status: 'assigned_to_visit',
      createdByEmployeeId: office.employeeId,
    });

    const customer = expectData<CustomerShape>(await archive(owner.authUserId));

    expect(customer).toMatchObject({
      status: 'cancelled',
      archived_reason: REASON,
      archived_by_name: 'בעלים',
      sites_cancelled: 2,
      visits_cancelled: 2,
    });
    expect(customer.archived_at).not.toBeNull();

    expect(await statusOf('customers', customerA)).toBe('cancelled');
    expect(await statusOf('sites', siteA1)).toBe('cancelled');
    expect(await statusOf('sites', siteA2)).toBe('cancelled');
    expect(await statusOf('customers', customerB)).toBe('active');
    expect(await statusOf('sites', siteB1)).toBe('active');

    for (const id of [today, future]) {
      expect(await visit(id)).toEqual({
        status: 'cancelled',
        cancelled_reason: `הלקוח הועבר לארכיון: ${REASON}`,
      });
    }
    expect((await visit(pastDone)).status).toBe('completed');
    expect((await visit(inProgress)).status).toBe('in_progress');
    expect((await visit(otherCustomers)).status).toBe('scheduled');

    // The ticket on the cancelled visit is left as the office's own cancel
    // leaves it; nothing anywhere was deleted.
    const tickets = await pool.query<{ status: string; deleted_at: Date | null }>(
      `select status::text as status, deleted_at from public.tickets where id = $1`,
      [ticket],
    );
    expect(tickets.rows[0]).toEqual({ status: 'assigned_to_visit', deleted_at: null });
    const deleted = await pool.query<{ count: number }>(
      `select (select count(*) from public.customers where deleted_at is not null)
            + (select count(*) from public.sites where deleted_at is not null)
            + (select count(*) from public.visits where deleted_at is not null) as count`,
    );
    expect(Number(deleted.rows[0]!.count)).toBe(0);

    const audit = await pool.query<{ action: string; entity_id: string; new_value: unknown }>(
      `select action, entity_id, new_value from public.audit_log order by occurred_at, id`,
    );
    expect(audit.rows.filter((row) => row.action === 'visit.cancelled')).toHaveLength(2);
    expect(audit.rows.find((row) => row.action === 'customer.archived')).toMatchObject({
      entity_id: customerA,
      new_value: {
        status: 'cancelled',
        reason: REASON,
        sites_cancelled: 2,
        visits_cancelled: 2,
      },
    });
  });

  it('leaves the archived sites out of every later generation, a plan change’s included', async () => {
    await archive(owner.authUserId);

    // What a plan change, a first plan and the daily roll all call.
    const outcome = await pgDatabase(pool).transaction((tx) =>
      generateVisitsForPlan(tx, { sitePlanId: planA1, siteId: siteA1, now: NOW }),
    );

    expect(outcome.created).toBe(0);
    const { rows } = await pool.query<{ count: number }>(
      `select count(*)::int as count from public.visits
        where site_id = $1 and status = 'scheduled'`,
      [siteA1],
    );
    expect(rows[0]!.count).toBe(0);
  });

  it('belongs to management alone', async () => {
    for (const actor of [office, senior]) {
      const response = await archive(actor.authUserId);
      expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
    }
    // A detail edit riding along does not lend the office the archive.
    const mixed = await api.patch(
      `/customers/${customerA}`,
      { name: 'Alpha', archived: true, archive_reason: REASON },
      { as: office.authUserId, now: NOW },
    );
    expect(errorCode(mixed)).toBe('ROLE_NOT_PERMITTED');
    expect((await archive(technician.authUserId)).status).toBe(403);

    const user = await createCustomerUser(pool, customerA, 'primary_account_owner');
    expect((await archive(user.authUserId)).status).toBe(403);

    expect(await statusOf('customers', customerA)).toBe('active');
    expect(await statusOf('sites', siteA1)).toBe('active');
  });

  it('takes a reason', async () => {
    const response = await archive(owner.authUserId, '  ');
    expect(errorCode(response)).toBe('VALIDATION_FAILED');
    expect(await statusOf('customers', customerA)).toBe('active');
  });

  it('refuses archiving twice, and restoring a customer who is not archived', async () => {
    const notArchived = await api.patch(
      `/customers/${customerA}`,
      { archived: false },
      { as: owner.authUserId, now: NOW },
    );
    expect(errorCode(notArchived)).toBe('CONFLICT');

    await archive(owner.authUserId);
    expect(errorCode(await archive(owner.authUserId))).toBe('CONFLICT');
  });

  it('keeps the charges already issued, and bills the archived sites nothing new', async () => {
    // February, a catch-up run from March: every site is billed.
    const february = await api.post(
      '/billing/run',
      { period_start: '2026-02-01' },
      { as: owner.authUserId, now: NOW },
    );
    expect(february.status).toBe(200);
    const before = await pool.query<{ id: string; amount: string; site_id: string }>(
      `select id, amount::text as amount, site_id from public.charges order by id`,
    );
    expect(before.rows).toHaveLength(3);

    await archive(owner.authUserId);

    const march = await api.post(
      '/billing/run',
      { period_start: '2026-03-01' },
      { as: owner.authUserId, now: NOW },
    );
    expect(march.status).toBe(200);

    const after = await pool.query<{ site_id: string; period: string }>(
      `select site_id, billing_period_start::text as period from public.charges
        order by site_id, billing_period_start`,
    );
    const periodsOf = (site: string) =>
      after.rows.filter((row) => row.site_id === site).map((row) => row.period);
    expect(periodsOf(siteA1)).toEqual(['2026-02-01']);
    expect(periodsOf(siteA2)).toEqual(['2026-02-01']);
    expect(periodsOf(siteB1)).toEqual(['2026-02-01', '2026-03-01']);

    const kept = await pool.query<{ id: string; amount: string; site_id: string }>(
      `select id, amount::text as amount, site_id from public.charges
        where id = any($1::uuid[]) order by id`,
      [before.rows.map((row) => row.id)],
    );
    expect(kept.rows).toEqual(before.rows);
  });
});

describe('reading an archived customer', () => {
  it('lists it under status=cancelled with when, why and by whom, for staff', async () => {
    await archive(owner.authUserId);

    const archived = expectData<{ items: CustomerShape[] }>(
      await api.get('/customers?status=cancelled', { as: office.authUserId }),
    ).items;
    expect(archived.map((row) => row.id)).toEqual([customerA]);
    expect(archived[0]).toMatchObject({ archived_reason: REASON, archived_by_name: 'בעלים' });

    const card = expectData<CustomerShape>(
      await api.get(`/customers/${customerA}`, { as: office.authUserId }),
    );
    expect(card).toMatchObject({ status: 'cancelled', archived_reason: REASON });
    expect(card.archived_at).not.toBeNull();

    const active = expectData<{ items: CustomerShape[] }>(
      await api.get('/customers?status=active', { as: office.authUserId }),
    ).items;
    expect(active.map((row) => row.id)).toEqual([customerB]);
  });

  it('tells a customer user it is archived, but not the office’s reason', async () => {
    await archive(owner.authUserId);
    const user = await createCustomerUser(pool, customerA, 'primary_account_owner');

    const card = expectData<CustomerShape>(
      await api.get(`/customers/${customerA}`, { as: user.authUserId }),
    );
    expect(card.archived_at).not.toBeNull();
    expect(card.archived_reason).toBeNull();
    expect(card.archived_by_name).toBeNull();
  });

  it('carries each site’s contact and, for staff, its regular technician', async () => {
    await pool.query(
      `update public.sites set contact_name = 'דנה', contact_phone = '050-1111111' where id = $1`,
      [siteA1],
    );
    const card = expectData<{ sites: Record<string, unknown>[] }>(
      await api.get(`/customers/${customerA}`, { as: office.authUserId }),
    );
    expect(card.sites.find((site) => site['id'] === siteA1)).toMatchObject({
      contact_name: 'דנה',
      contact_phone: '050-1111111',
      default_technician_id: technician.employeeId,
      default_technician_name: 'טכנאי קבוע',
      default_technician_active: true,
    });

    const user = await createCustomerUser(pool, customerA, 'primary_account_owner');
    const theirs = expectData<{ sites: Record<string, unknown>[] }>(
      await api.get(`/customers/${customerA}`, { as: user.authUserId }),
    );
    const site = theirs.sites.find((row) => row['id'] === siteA1)!;
    expect(site['contact_name']).toBe('דנה');
    expect(site).not.toHaveProperty('default_technician_id');
  });
});

describe('restoring a customer', () => {
  it('brings the customer and its sites back, and generates the schedule again', async () => {
    const future = await createVisit(pool, siteA1, planA1, { scheduledDate: '2026-03-17' });
    await archive(owner.authUserId);

    const customer = expectData<CustomerShape>(
      await api.patch(
        `/customers/${customerA}`,
        { archived: false },
        { as: owner.authUserId, now: NOW },
      ),
    );

    expect(customer).toMatchObject({
      status: 'active',
      archived_at: null,
      archived_reason: null,
      archived_by_name: null,
      sites_restored: 2,
    });
    expect(customer.visits_created).toBeGreaterThan(0);
    expect(await statusOf('sites', siteA1)).toBe('active');
    expect(await statusOf('sites', siteA2)).toBe('active');

    // The cancellation is history; a new visit takes its date, and the
    // regular technician takes the new visits.
    expect((await visit(future)).status).toBe('cancelled');
    const regenerated = await pool.query<{ scheduled_date: string; assignee: string | null }>(
      `select v.scheduled_date::text as scheduled_date,
              (select va.employee_id::text from public.visit_assignments va
                where va.visit_id = v.id and va.deleted_at is null) as assignee
         from public.visits v
        where v.site_id = $1 and v.status = 'scheduled'
        order by v.scheduled_date`,
      [siteA1],
    );
    expect(regenerated.rows.length).toBe(customer.visits_created);
    expect(regenerated.rows.map((row) => row.scheduled_date)).toContain('2026-03-17');
    expect(regenerated.rows.every((row) => row.scheduled_date >= '2026-03-10')).toBe(true);
    expect(new Set(regenerated.rows.map((row) => row.assignee))).toEqual(
      new Set([technician.employeeId]),
    );

    const audit = await pool.query<{ action: string }>(
      `select action from public.audit_log where entity_id = $1 order by occurred_at, id`,
      [customerA],
    );
    expect(audit.rows.map((row) => row.action)).toEqual(['customer.archived', 'customer.restored']);
  });

  it('belongs to management alone', async () => {
    await archive(owner.authUserId);
    const response = await api.patch(
      `/customers/${customerA}`,
      { archived: false },
      { as: office.authUserId, now: NOW },
    );
    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
    expect(await statusOf('customers', customerA)).toBe('cancelled');
  });
});
