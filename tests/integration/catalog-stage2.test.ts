import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  addAfterPhoto,
  assignVisit,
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
 * The maintenance catalog, stage 2 — DECISIONS.md section 40, the owner's
 * part C of 2026-09-27:
 *
 *   * actual time takes hours off the quota, through the ledger; the tier's
 *     hour is an estimate, never deducted;
 *   * a ticket shows its tier and its actual time; a gap over half the hour
 *     is flagged to management;
 *   * work that does not fit what is left of the quota waits for an
 *     approved overage;
 *   * a surcharge is its own charge, VAT on top, only after the customer's
 *     recorded approval.
 */

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteEmployee: { customerUserId: string; authUserId: string };
let siteId: string;
let planId: string;
let tierA: string;
let pipes: string;

const NOW = new Date('2026-09-10T08:00:00.000Z');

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
  technician = await createEmployee(pool, 'technician');
  const customerId = await createCustomer(pool, 'קפה');
  siteId = await createSite(pool, customerId, 'סניף מרכז');
  // Two visits of an hour and a half: 180 minutes a month.
  planId = await createSitePlan(pool, siteId, owner.employeeId, { visitsPerMonth: 2 });
  await pool.query(`update public.site_plans set hours_per_visit = 1.50 where id = $1`, [planId]);
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', { siteIds: [siteId] });

  // The catalog is truncated with everything else; one tier and one surcharge.
  const tier = await pool.query<{ id: string }>(
    `insert into public.maintenance_rate_tiers (code, name, max_items, max_repairs_per_item, quota_hours, sort_order)
     values ('א', 'תעריף א''', 5, 3, 1.00, 1) returning id`,
  );
  tierA = tier.rows[0]!.id;
  const surcharge = await pool.query<{ id: string }>(
    `insert into public.maintenance_surcharges (name, amount) values ('פתיחת סתימת צנרת', 400.00) returning id`,
  );
  pipes = surcharge.rows[0]!.id;
});

async function completedVisit(start: string, minutes: number): Promise<string> {
  const visitId = await createVisit(pool, siteId, planId, { scheduledDate: start.slice(0, 10) });
  await pool.query(
    `update public.visits
        set status = 'completed', actual_start_at = $2::timestamptz,
            actual_end_at = $2::timestamptz + ($3 || ' minutes')::interval
      where id = $1`,
    [visitId, start, String(minutes)],
  );
  return visitId;
}

const quota = async (as: string) =>
  expectData<{
    granted_minutes: number;
    used_minutes: number;
    remaining_minutes: number;
    entries: { minutes: number }[];
  }>(await api.get(`/sites/${siteId}/quota?period=2026-09-01`, { as, now: NOW }));

describe('the quota ledger', () => {
  it('takes the actual time of a completed visit off the balance', async () => {
    const before = await quota(office.authUserId);
    expect(before).toMatchObject({ granted_minutes: 180, used_minutes: 0, remaining_minutes: 180 });

    // Planned 180 minutes, took 95: 95 leave the quota, not 180, not a tier hour.
    await completedVisit('2026-09-08T06:00:00.000Z', 95);

    const after = await quota(office.authUserId);
    expect(after).toMatchObject({ granted_minutes: 180, used_minutes: 95, remaining_minutes: 85 });
    expect(after.entries.map((entry) => entry.minutes)).toEqual([95]);
  });

  it('is shown to the account owner and the office, not to a site employee or a technician', async () => {
    expect((await quota(accountOwner.authUserId)).remaining_minutes).toBe(180);
    const refused = await api.get(`/sites/${siteId}/quota`, {
      as: siteEmployee.authUserId,
      now: NOW,
    });
    expect(refused.status).toBe(403);
    const byTechnician = await api.get(`/sites/${siteId}/quota`, {
      as: technician.authUserId,
      now: NOW,
    });
    expect(byTechnician.status).toBe(403);
  });

  it('keeps each month on its own: hours do not roll over', async () => {
    await completedVisit('2026-08-20T06:00:00.000Z', 120);
    expect((await quota(office.authUserId)).used_minutes).toBe(0);
  });

  it('follows the visit: an entry disappears when a completion is withdrawn', async () => {
    const visitId = await completedVisit('2026-09-08T06:00:00.000Z', 60);
    // A terminal visit cannot move back; a soft delete withdraws it.
    await pool.query(`update public.visits set deleted_at = now() where id = $1`, [visitId]);
    expect((await quota(office.authUserId)).used_minutes).toBe(0);
  });
});

describe('a ticket planned against a tier', () => {
  async function closedTicketTaking(minutes: number): Promise<string> {
    const visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-09' });
    const ticketId = await createTicket(pool, siteId, {
      visitId,
      status: 'in_progress',
      createdByEmployeeId: office.employeeId,
    });
    await pool.query(`update public.tickets set maintenance_tier_id = $2 where id = $1`, [
      ticketId,
      tierA,
    ]);
    await addAfterPhoto(pool, ticketId, technician.employeeId);
    await pool.query(`update public.tickets set status = 'done' where id = $1`, [ticketId]);
    // The status history the actual time is read from: in progress, then done.
    await pool.query(
      `insert into public.ticket_status_history
         (ticket_id, from_status, to_status, changed_by_type, changed_by_employee_id, changed_at)
       values ($1, 'assigned_to_visit', 'in_progress', 'employee', $2, now() - ($3 || ' minutes')::interval),
              ($1, 'in_progress', 'done', 'employee', $2, now())`,
      [ticketId, technician.employeeId, String(minutes)],
    );
    return ticketId;
  }

  it('shows the tier and the actual time, and flags a gap over half the hour to management', async () => {
    const onTime = await closedTicketTaking(70);
    const long = await closedTicketTaking(120);

    const seenOnTime = expectData<{
      maintenance_tier: { code: string };
      actual_minutes: number;
      tier_gap_flagged: boolean;
    }>(await api.get(`/tickets/${onTime}`, { as: office.authUserId, now: NOW }));
    expect(seenOnTime).toMatchObject({
      maintenance_tier: { code: 'א' },
      actual_minutes: 70,
      tier_gap_flagged: false,
    });

    const seenLong = expectData<{
      actual_minutes: number;
      tier_gap_flagged: boolean;
      tier_gap_percent: number;
    }>(await api.get(`/tickets/${long}`, { as: office.authUserId, now: NOW }));
    expect(seenLong).toMatchObject({
      actual_minutes: 120,
      tier_gap_flagged: true,
      tier_gap_percent: 100,
    });

    const summary = expectData<{ tickets_tier_gap: { id: string }[] }>(
      await api.get('/business-summary', { as: owner.authUserId }),
    );
    expect(summary.tickets_tier_gap.map((row) => row.id)).toEqual([long]);

    // The customer sees the tier and the time, not management's flag.
    const byCustomer = expectData<{ tier_gap_flagged: boolean; tier_gap_percent: number | null }>(
      await api.get(`/tickets/${long}`, { as: accountOwner.authUserId, now: NOW }),
    );
    expect(byCustomer).toMatchObject({ tier_gap_flagged: false, tier_gap_percent: null });
  });

  it('is set by the office; a customer cannot plan one', async () => {
    const visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-15' });
    const ticketId = await createTicket(pool, siteId, {
      visitId,
      status: 'assigned_to_visit',
      createdByCustomerUserId: accountOwner.customerUserId,
    });
    const set = expectData<{ maintenance_tier: { id: string } }>(
      await api.patch(
        `/tickets/${ticketId}/tier`,
        { maintenance_tier_id: tierA },
        { as: office.authUserId, now: NOW },
      ),
    );
    expect(set.maintenance_tier.id).toBe(tierA);
    const byCustomer = await api.patch(
      `/tickets/${ticketId}/tier`,
      { maintenance_tier_id: null },
      { as: accountOwner.authUserId, now: NOW },
    );
    expect(byCustomer.status).toBe(403);
  });

  it('may not start when its hour does not fit the quota left, until an overage is approved', async () => {
    // 180 granted; a visit took 150: 30 minutes left, less than tier A's hour.
    await completedVisit('2026-09-07T06:00:00.000Z', 150);
    const visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-10' });
    await assignVisit(pool, visitId, technician.employeeId);
    const ticketId = await createTicket(pool, siteId, {
      visitId,
      status: 'assigned_to_visit',
      createdByEmployeeId: office.employeeId,
    });
    await pool.query(`update public.tickets set maintenance_tier_id = $2 where id = $1`, [
      ticketId,
      tierA,
    ]);

    const card = expectData<{
      quota: { fits: boolean; remaining_minutes: number; approval_required: boolean };
    }>(await api.get(`/tickets/${ticketId}`, { as: office.authUserId, now: NOW }));
    expect(card.quota).toMatchObject({
      fits: false,
      remaining_minutes: 30,
      approval_required: true,
    });

    const refused = await api.patch(
      `/tickets/${ticketId}/status`,
      { status: 'in_progress' },
      { as: technician.authUserId, now: NOW },
    );
    expect(errorCode(refused)).toBe('QUOTA_APPROVAL_REQUIRED');

    await pool.query(
      `insert into public.time_overages
         (ticket_id, site_id, estimated_extra_minutes, estimated_extra_cost, status, reason, created_by_employee_id)
       values ($1, $2, 30, 150.00, 'approved', 'חריגה מהמכסה', $3)`,
      [ticketId, siteId, office.employeeId],
    );
    const started = expectData<{ status: string }>(
      await api.patch(
        `/tickets/${ticketId}/status`,
        { status: 'in_progress' },
        { as: technician.authUserId, now: NOW },
      ),
    );
    expect(started.status).toBe('in_progress');
  });
});

describe('a surcharge', () => {
  async function ticketForTechnician(): Promise<string> {
    const visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-10' });
    await assignVisit(pool, visitId, technician.employeeId);
    return createTicket(pool, siteId, {
      visitId,
      status: 'assigned_to_visit',
      createdByEmployeeId: office.employeeId,
    });
  }

  async function run(): Promise<{
    issued: { charge_type: string; source_id: string; amount: string; vat_amount: string }[];
  }> {
    return expectData(
      await api.post(
        '/billing/run',
        { period_start: '2026-09-01', sources: ['surcharge'] },
        { as: owner.authUserId, now: NOW },
      ),
    );
  }

  it('is charged separately, VAT on top, once the customer approved it in the app', async () => {
    const ticketId = await ticketForTechnician();
    const requested = expectData<{ id: string; status: string; amount: string }>(
      await api.post(
        '/surcharge-applications',
        { surcharge_id: pipes, ticket_id: ticketId, note: 'סתימה בכיור' },
        { as: technician.authUserId, now: NOW },
      ),
    );
    expect(requested).toMatchObject({ status: 'pending_approval', amount: '400.00' });

    // Nothing is charged while it waits.
    expect((await run()).issued).toEqual([]);

    // A site employee cannot approve spend.
    const bySiteEmployee = await api.post(
      `/surcharge-applications/${requested.id}/customer-decision`,
      { decision: 'approved' },
      { as: siteEmployee.authUserId, now: NOW },
    );
    expect(bySiteEmployee.status).toBe(403);

    const approved = expectData<{
      status: string;
      approval_channel: string;
      decided_by_name: string;
    }>(
      await api.post(
        `/surcharge-applications/${requested.id}/customer-decision`,
        { decision: 'approved' },
        { as: accountOwner.authUserId, now: NOW },
      ),
    );
    expect(approved).toMatchObject({ status: 'approved', approval_channel: 'in_app' });

    const issued = (await run()).issued;
    expect(issued).toEqual([
      expect.objectContaining({
        charge_type: 'surcharge',
        source_id: requested.id,
        amount: '400.00',
        vat_amount: '72.00',
      }),
    ]);
    // Once.
    expect((await run()).issued).toEqual([]);
  });

  it('records a decision given by phone with who decided, and a declined one is never charged', async () => {
    const ticketId = await ticketForTechnician();
    const phoned = expectData<{ id: string }>(
      await api.post(
        '/surcharge-applications',
        { surcharge_id: pipes, ticket_id: ticketId },
        { as: office.authUserId, now: NOW },
      ),
    );
    const byTechnician = await api.post(
      `/surcharge-applications/${phoned.id}/record-decision`,
      { decision: 'approved', channel: 'phone', approver_name: 'דנה' },
      { as: technician.authUserId, now: NOW },
    );
    expect(byTechnician.status).toBe(403);
    const recorded = expectData<{
      status: string;
      approval_channel: string;
      decided_by_name: string;
      recorded_by_name: string;
    }>(
      await api.post(
        `/surcharge-applications/${phoned.id}/record-decision`,
        { decision: 'approved', channel: 'phone', approver_name: 'דנה' },
        { as: office.authUserId, now: NOW },
      ),
    );
    expect(recorded).toMatchObject({
      status: 'approved',
      approval_channel: 'phone',
      decided_by_name: 'דנה',
    });
    expect(recorded.recorded_by_name).not.toBeNull();

    const declinedTicket = await ticketForTechnician();
    const declined = expectData<{ id: string }>(
      await api.post(
        '/surcharge-applications',
        { surcharge_id: pipes, ticket_id: declinedTicket },
        { as: office.authUserId, now: NOW },
      ),
    );
    expectData(
      await api.post(
        `/surcharge-applications/${declined.id}/customer-decision`,
        { decision: 'declined', reason: 'לא עכשיו' },
        { as: accountOwner.authUserId, now: NOW },
      ),
    );

    const issued = (await run()).issued.map((charge) => charge.source_id);
    expect(issued).toEqual([phoned.id]);
  });

  it('cannot be approved in the database without who, when and how, nor charged unapproved', async () => {
    const ticketId = await ticketForTechnician();
    const pending = expectData<{ id: string }>(
      await api.post(
        '/surcharge-applications',
        { surcharge_id: pipes, ticket_id: ticketId },
        { as: office.authUserId, now: NOW },
      ),
    );
    await expect(
      pool.query(`update public.surcharge_applications set status = 'approved' where id = $1`, [
        pending.id,
      ]),
    ).rejects.toThrow(/surcharge_applications_decision_recorded/);
    await expect(
      pool.query(
        `insert into public.charges (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, description)
         values ($1, 'surcharge', $2, 400.00, 72.00, '{}'::jsonb, 'x')`,
        [siteId, pending.id],
      ),
    ).rejects.toThrow(/Charge source not found/);
  });
});
