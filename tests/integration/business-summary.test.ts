import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { addDaysToIsoDate, businessDate } from '@argaman/business-rules';
import type { OwnerAttention } from '@argaman/api-client';

import { createTestApi, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
  createCustomer,
  createCustomerUser,
  createEmployee,
  createLead,
  createSite,
  createSitePlan,
  createSosRequest,
  createTicket,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * GET /business-summary — the counts on the owner's home screen.
 *
 * Every figure is `count(*)` over a status the state machines define, so
 * what is asserted is that each count reads the right rows and no others: an
 * active site and not a frozen one, today's visit and not tomorrow's, a
 * ticket still open and not one done, an emergency not yet resolved with the
 * one that has waited longest named. And that the door is the owner's alone.
 */

interface Summary {
  as_of: string;
  customers: { active: number };
  sites: { active: number };
  visits_today: { scheduled: number; in_progress: number; completed: number; cancelled: number };
  /** Distinct technicians on today's visits in progress (§28, amended 2026-09-29). */
  technicians_in_field: number;
  tickets_open: { open: number; assigned_to_visit: number; in_progress: number };
  sos_open: {
    count: number;
    oldest: { id: string; site_name: string; status: string; requested_at: string } | null;
  };
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let seniorTechnician: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let customerId: string;
let siteA: string;
let siteB: string;

const today = (): string => businessDate(new Date());

async function summary(): Promise<Summary> {
  return expectData<Summary>(await api.get('/business-summary', { as: ownerAdmin.authUserId }));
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
  ownerAdmin = await createEmployee(pool, 'owner_admin');
  officeStaff = await createEmployee(pool, 'office_staff');
  seniorTechnician = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician');
  customerId = await createCustomer(pool, 'Alpha Foods');
  siteA = await createSite(pool, customerId, 'Alpha North');
  siteB = await createSite(pool, customerId, 'Alpha South');
});

describe('who may see it', () => {
  it('is the owner alone: the same matrix row as the financial dashboard', async () => {
    const accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
    for (const actor of [officeStaff, seniorTechnician, technician, accountOwner]) {
      const call = await api.get('/business-summary', { as: actor.authUserId });
      expect(call.status).toBe(403);
    }
    const owner = await api.get('/business-summary', { as: ownerAdmin.authUserId });
    expect(owner.status).toBe(200);
  });
});

describe('the business', () => {
  it('counts active customers and sites, and leaves frozen, cancelled and deleted ones out', async () => {
    const other = await createCustomer(pool, 'Beta Bakery');
    const frozen = await createSite(pool, other, 'Beta Frozen');
    await pool.query(`update public.sites set status = 'frozen' where id = $1`, [frozen]);
    const cancelled = await createSite(pool, other, 'Beta Cancelled');
    await pool.query(`update public.sites set status = 'cancelled' where id = $1`, [cancelled]);
    const gone = await createCustomer(pool, 'Gone Ltd');
    await pool.query(`update public.customers set deleted_at = now() where id = $1`, [gone]);

    const data = await summary();

    expect(data.as_of).toBe(today());
    expect(data.customers.active).toBe(2);
    expect(data.sites.active).toBe(2);
  });
});

describe('today', () => {
  it("counts today's visits by status and not tomorrow's", async () => {
    const planId = await createSitePlan(pool, siteA, ownerAdmin.employeeId);
    const now = today();
    await createVisit(pool, siteA, planId, { scheduledDate: now });
    await createVisit(pool, siteA, planId, { scheduledDate: now, status: 'in_progress' });
    await createVisit(pool, siteB, planId, { scheduledDate: now, status: 'completed' });
    // A cancelled visit records when it was cancelled; the schema insists.
    const cancelled = await createVisit(pool, siteB, planId, { scheduledDate: now });
    await pool.query(
      `update public.visits set status = 'cancelled', cancelled_at = now(), cancelled_reason = 'בדיקה'
        where id = $1`,
      [cancelled],
    );
    await createVisit(pool, siteB, planId, { scheduledDate: '2099-01-05' });

    const data = await summary();

    expect(data.visits_today).toEqual({
      scheduled: 1,
      in_progress: 1,
      completed: 1,
      cancelled: 1,
    });
  });

  it('counts the tickets still open by status, and none that are finished', async () => {
    // Past `open`, a ticket belongs to a visit; the schema insists.
    const planId = await createSitePlan(pool, siteA, ownerAdmin.employeeId);
    const visitId = await createVisit(pool, siteA, planId, { scheduledDate: today() });
    const by = { createdByEmployeeId: officeStaff.employeeId };
    await createTicket(pool, siteA, { ...by, status: 'open' });
    await createTicket(pool, siteA, { ...by, status: 'open' });
    await createTicket(pool, siteA, { ...by, visitId, status: 'assigned_to_visit' });
    await createTicket(pool, siteB, { ...by, visitId, status: 'in_progress' });
    await createTicket(pool, siteB, { ...by, visitId, status: 'done' });
    // Reached the way the state machine allows: from in_progress, with a reason.
    const incomplete = await createTicket(pool, siteB, { ...by, visitId, status: 'in_progress' });
    await pool.query(
      `update public.tickets set status = 'incomplete', incomplete_reason = 'בדיקה' where id = $1`,
      [incomplete],
    );
    const cancelled = await createTicket(pool, siteB, { ...by, status: 'open' });
    await pool.query(
      `update public.tickets set status = 'cancelled', cancelled_at = now() where id = $1`,
      [cancelled],
    );

    const data = await summary();

    expect(data.tickets_open).toEqual({ open: 2, assigned_to_visit: 1, in_progress: 1 });
  });

  it('counts the emergencies not yet resolved and names the one waiting longest', async () => {
    const newer = await createSosRequest(pool, siteA, technician.employeeId);
    const older = await createSosRequest(pool, siteB, technician.employeeId);
    await pool.query(
      `update public.sos_requests set requested_at = now() - interval '40 minutes' where id = $1`,
      [older],
    );
    // Claimed is still open; resolved is not.
    await pool.query(
      `update public.sos_requests
          set status = 'claimed', claimed_by_employee_id = $2, claimed_at = now() where id = $1`,
      [newer, technician.employeeId],
    );
    const resolved = await createSosRequest(pool, siteA, technician.employeeId);
    await pool.query(
      `update public.sos_requests
          set status = 'resolved', claimed_by_employee_id = $2, claimed_at = now(), resolved_at = now()
        where id = $1`,
      [resolved, technician.employeeId],
    );

    const data = await summary();

    expect(data.sos_open.count).toBe(2);
    expect(data.sos_open.oldest).toMatchObject({
      id: older,
      site_name: 'Alpha South',
      status: 'open',
    });
  });

  it('reports zero and no call rather than nothing when the day is quiet', async () => {
    const data = await summary();

    expect(data.visits_today).toEqual({ scheduled: 0, in_progress: 0, completed: 0, cancelled: 0 });
    expect(data.technicians_in_field).toBe(0);
    expect(data.tickets_open).toEqual({ open: 0, assigned_to_visit: 0, in_progress: 0 });
    expect(data.sos_open).toEqual({
      count: 0,
      oldest: null,
      long_open_hours: 6,
      long_open: [],
      awaiting_billing_decision: 0,
    });
  });
});

/**
 * "Technicians in the field now" — the fourth of the phone's four large
 * numbers (DECISIONS.md §28, amended 2026-09-29): the distinct technicians
 * on live assignments of today's visits in progress. One person on two such
 * visits is one person in the field; a scheduled visit, another day's visit
 * and a withdrawn assignment put nobody there.
 */
describe('technicians in the field now', () => {
  it('counts distinct technicians on live assignments of today, in progress, and nobody else', async () => {
    const planId = await createSitePlan(pool, siteA, ownerAdmin.employeeId);
    const now = today();
    const secondTechnician = await createEmployee(pool, 'technician');
    const thirdTechnician = await createEmployee(pool, 'technician');

    // Two visits in progress today; the first technician works both, so the
    // three live assignments are two people in the field.
    const first = await createVisit(pool, siteA, planId, {
      scheduledDate: now,
      status: 'in_progress',
    });
    await assignVisit(pool, first, technician.employeeId);
    await assignVisit(pool, first, secondTechnician.employeeId, 'assisting');
    const second = await createVisit(pool, siteB, planId, {
      scheduledDate: now,
      status: 'in_progress',
    });
    await assignVisit(pool, second, technician.employeeId);

    // Not in the field: a visit still only scheduled, yesterday's visit left
    // in progress, and an assignment that was withdrawn.
    const scheduled = await createVisit(pool, siteA, planId, { scheduledDate: now });
    await assignVisit(pool, scheduled, thirdTechnician.employeeId);
    const otherDay = await createVisit(pool, siteB, planId, {
      scheduledDate: addDaysToIsoDate(businessDate(new Date()), -1),
      status: 'in_progress',
    });
    await assignVisit(pool, otherDay, thirdTechnician.employeeId);
    const withdrawn = await assignVisit(pool, second, thirdTechnician.employeeId, 'assisting');
    await pool.query(`update public.visit_assignments set deleted_at = now() where id = $1`, [
      withdrawn,
    ]);

    expect((await summary()).technicians_in_field).toBe(2);
  });

  it('leaves a demonstration visit out for the owner who turned the switch off (§42)', async () => {
    const planId = await createSitePlan(pool, siteA, ownerAdmin.employeeId);
    const real = await createVisit(pool, siteA, planId, {
      scheduledDate: today(),
      status: 'in_progress',
    });
    await assignVisit(pool, real, technician.employeeId);
    const demoTechnician = await createEmployee(pool, 'technician');
    const demo = await createVisit(pool, siteB, planId, {
      scheduledDate: today(),
      status: 'in_progress',
    });
    await assignVisit(pool, demo, demoTechnician.employeeId);
    await pool.query(`update public.visits set is_demo = true where id = $1`, [demo]);

    // The switch is on by default: the demonstration technician is counted.
    expect((await summary()).technicians_in_field).toBe(2);

    await api.patch('/me/preferences', { show_demo_data: false }, { as: ownerAdmin.authUserId });
    expect((await summary()).technicians_in_field).toBe(1);
  });
});

/**
 * "What needs me now" — the first layer of the owner's home (owner
 * instruction, 2026-09-27, evening). Six lists; each must fill from its own
 * case and nothing else, name the record its row opens, and empty once the
 * case is dealt with — the screen leaves an empty list off.
 */
describe('what needs me now', () => {
  async function attention(): Promise<OwnerAttention> {
    const data = expectData<{ attention: OwnerAttention }>(
      await api.get('/business-summary', { as: ownerAdmin.authUserId }),
    );
    return data.attention;
  }

  const ids = (list: { items: { id: string }[] }): string[] => list.items.map((item) => item.id);

  it('is six empty lists on a quiet day', async () => {
    const data = await attention();
    expect(data.open_sos).toEqual({ count: 0, items: [] });
    expect(data.overages_awaiting_review).toEqual({ count: 0, items: [] });
    expect(data.unassigned_visits_tomorrow).toMatchObject({ count: 0, items: [] });
    expect(data.unbilled_work).toEqual({ count: 0, items: [] });
    expect(data.late_customers).toMatchObject({ count: 0, items: [] });
    expect(data.overdue_leads).toEqual({ count: 0, items: [] });
  });

  it('lists the open emergencies, longest waiting first, marks one open past six hours, and drops a resolved one', async () => {
    const recent = await createSosRequest(pool, siteA, technician.employeeId);
    const old = await createSosRequest(pool, siteB, technician.employeeId);
    await pool.query(
      `update public.sos_requests
          set requested_at = now() - interval '7 hours', commitment_starts_at = now() - interval '7 hours'
        where id = $1`,
      [old],
    );
    const resolved = await createSosRequest(pool, siteA, technician.employeeId);
    await pool.query(
      `update public.sos_requests
          set status = 'resolved', claimed_by_employee_id = $2, claimed_at = now(), resolved_at = now()
        where id = $1`,
      [resolved, technician.employeeId],
    );

    const data = await attention();

    expect(data.open_sos.count).toBe(2);
    expect(ids(data.open_sos)).toEqual([old, recent]);
    expect(data.open_sos.items[0]).toMatchObject({ site_name: 'Alpha South', long_open: true });
    expect(data.open_sos.items[1]).toMatchObject({ long_open: false });
  });

  it('lists an overage the customer approved until management reviews it, and none still waiting for the customer', async () => {
    const ticketId = await createTicket(pool, siteA, {
      createdByEmployeeId: officeStaff.employeeId,
    });
    const overage = async (status: string): Promise<string> => {
      const { rows } = await pool.query<{ id: string }>(
        `insert into public.time_overages
           (ticket_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason, status,
            created_by_employee_id)
         values ($1, $2, 60, 250, 'פירוק', $3::public.overage_status, $4)
         returning id`,
        [ticketId, siteA, status, technician.employeeId],
      );
      return rows[0]!.id;
    };
    const approved = await overage('approved');
    await overage('pending_customer_approval');
    await overage('pending_manual_approval');

    const before = await attention();
    expect(ids(before.overages_awaiting_review)).toEqual([approved]);
    expect(before.overages_awaiting_review.items[0]).toMatchObject({
      site_name: 'Alpha North',
      estimated_extra_cost: '250.00',
    });

    await pool.query(
      `update public.time_overages
          set status = 'management_reviewed', management_reviewed_by_employee_id = $2,
              management_reviewed_at = now()
        where id = $1`,
      [approved, ownerAdmin.employeeId],
    );
    expect((await attention()).overages_awaiting_review.items).toEqual([]);
  });

  it("lists tomorrow's visits with no technician, and not today's, an assigned one or a cancelled one", async () => {
    const planId = await createSitePlan(pool, siteA, ownerAdmin.employeeId);
    const tomorrow = addDaysToIsoDate(businessDate(new Date()), 1);
    const bare = await createVisit(pool, siteA, planId, { scheduledDate: tomorrow });
    const staffed = await createVisit(pool, siteB, planId, { scheduledDate: tomorrow });
    await assignVisit(pool, staffed, technician.employeeId);
    await createVisit(pool, siteA, planId, { scheduledDate: today() });
    const cancelled = await createVisit(pool, siteB, planId, { scheduledDate: tomorrow });
    await pool.query(
      `update public.visits set status = 'cancelled', cancelled_at = now(), cancelled_reason = 'בדיקה'
        where id = $1`,
      [cancelled],
    );

    const before = await attention();
    expect(before.unassigned_visits_tomorrow.date).toBe(tomorrow);
    expect(ids(before.unassigned_visits_tomorrow)).toEqual([bare]);

    await assignVisit(pool, bare, technician.employeeId);
    expect((await attention()).unassigned_visits_tomorrow.items).toEqual([]);
  });

  it('lists finished work the billing run has not billed, and empties once it runs — except a call waiting for a decision', async () => {
    await createSitePlan(pool, siteA, ownerAdmin.employeeId, { sosHourlyRate: '400.00' });

    // A call worked from arrival to departure and resolved: the run bills it.
    const worked = await createSosRequest(pool, siteA, technician.employeeId);
    await pool.query(
      `update public.sos_requests
          set status = 'resolved', claimed_by_employee_id = $2, claimed_at = now() - interval '2 hours',
              technician_arrived_at = now() - interval '2 hours',
              technician_departed_at = now() - interval '30 minutes',
              departure_source = 'technician', departure_recorded_by_employee_id = $2,
              resolved_at = now() - interval '20 minutes'
        where id = $1`,
      [worked, technician.employeeId],
    );
    // Closed with an arrival and no departure: management decides first (§39).
    const undecided = await createSosRequest(pool, siteA, technician.employeeId);
    await pool.query(
      `update public.sos_requests
          set status = 'resolved', claimed_by_employee_id = $2, claimed_at = now() - interval '3 hours',
              technician_arrived_at = now() - interval '3 hours', resolved_at = now() - interval '10 minutes'
        where id = $1`,
      [undecided, technician.employeeId],
    );
    // Waived by management: decided, nothing to bill.
    const waived = await createSosRequest(pool, siteA, technician.employeeId);
    await pool.query(
      `update public.sos_requests
          set status = 'resolved', claimed_by_employee_id = $2, claimed_at = now() - interval '3 hours',
              technician_arrived_at = now() - interval '3 hours', resolved_at = now() - interval '5 minutes',
              billing_waived_at = now(), billing_waived_by_employee_id = $3, billing_waive_reason = 'בדיקה'
        where id = $1`,
      [waived, technician.employeeId, ownerAdmin.employeeId],
    );

    const ticketId = await createTicket(pool, siteA, {
      createdByEmployeeId: officeStaff.employeeId,
    });
    const reviewed = async (cost: string, tolerance: boolean): Promise<string> => {
      const { rows } = await pool.query<{ id: string }>(
        `insert into public.time_overages
           (ticket_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason, status,
            tolerance_applied, created_by_employee_id, management_reviewed_by_employee_id,
            management_reviewed_at)
         values ($1, $2, 90, $3::numeric, 'פירוק', 'management_reviewed', $4, $5, $6, now())
         returning id`,
        [ticketId, siteA, cost, tolerance, technician.employeeId, ownerAdmin.employeeId],
      );
      return rows[0]!.id;
    };
    const overage = await reviewed('300.00', false);
    await reviewed('0.00', true);

    const quote = (
      await pool.query<{ id: string }>(
        `insert into public.quotes
           (site_id, source, description, is_standard, outcome, agreed_price,
            closed_by_employee_id, closed_at, created_by_employee_id)
         values ($1, 'technician_identified', 'החלפת מנוע', true, 'accepted', 1500, $2, now(), $2)
         returning id`,
        [siteB, ownerAdmin.employeeId],
      )
    ).rows[0]!.id;

    const catalogLine = (
      await pool.query<{ id: string }>(
        `insert into public.maintenance_surcharges (name, amount) values ('פתיחת סתימת צנרת', 400.00) returning id`,
      )
    ).rows[0]!.id;
    const surcharge = (
      await pool.query<{ id: string }>(
        `insert into public.surcharge_applications
           (site_id, surcharge_id, ticket_id, name, amount, status, requested_by_employee_id,
            decided_at, approval_channel, approver_name, recorded_by_employee_id)
         values ($1, $2, $3, 'פתיחת סתימת צנרת', 400.00, 'approved', $4, now(), 'phone', 'דנה', $4)
         returning id`,
        [siteA, catalogLine, ticketId, officeStaff.employeeId],
      )
    ).rows[0]!.id;

    const before = await attention();
    expect(before.unbilled_work.count).toBe(5);
    expect(new Set(ids(before.unbilled_work))).toEqual(
      new Set([worked, undecided, overage, quote, surcharge]),
    );
    const byId = new Map(before.unbilled_work.items.map((item) => [item.id, item]));
    expect(byId.get(worked)).toMatchObject({
      kind: 'sos',
      awaiting_decision: false,
      needs_the_call: false,
      amount: null,
    });
    expect(byId.get(undecided)).toMatchObject({
      kind: 'sos',
      awaiting_decision: true,
      needs_the_call: true,
    });
    expect(byId.get(overage)).toMatchObject({ kind: 'overage', amount: '300.00' });
    expect(byId.get(quote)).toMatchObject({
      kind: 'quote',
      amount: '1500.00',
      site_name: 'Alpha South',
    });
    expect(byId.get(surcharge)).toMatchObject({ kind: 'surcharge', amount: '400.00' });

    // The run — every source, the month in progress, as the finance screen
    // sends it — bills what it can; the call waiting for a decision stays.
    const run = await api.post('/billing/run', {}, { as: ownerAdmin.authUserId });
    expect(run.status).toBe(200);

    expect(ids((await attention()).unbilled_work)).toEqual([undecided]);
  });

  it('lists a customer whose charge is unpaid 30 days after issue, and not a recent one, a paid one or one a credit covers', async () => {
    const planA = await createSitePlan(pool, siteA, ownerAdmin.employeeId);
    const charge = async (
      siteId: string,
      planId: string,
      daysAgo: number,
      status: 'unpaid' | 'paid' = 'unpaid',
    ): Promise<string> => {
      const { rows } = await pool.query<{ id: string }>(
        `insert into public.charges
           (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, status, paid_at,
            billing_period_start, billing_period_end, created_at)
         values ($1, 'plan_monthly', $2, 1000.00, 180.00, '{}'::jsonb, $3::public.charge_status,
                 case when $3 = 'paid' then now() end,
                 -- A distinct whole month per charge: one plan charge per site
                 -- per calendar month is a database rule, and two charges 30
                 -- days apart can share a month. The case reads created_at only.
                 ('2020-01-01'::date + make_interval(months => $4::int))::date,
                 ('2020-01-01'::date + make_interval(months => $4::int + 1) - interval '1 day')::date,
                 now() - make_interval(days => $4::int))
         returning id`,
        [siteId, planId, status, daysAgo],
      );
      return rows[0]!.id;
    };

    // Alpha: one charge 40 days old and unpaid, one 10 days old.
    await charge(siteA, planA, 40);
    await charge(siteA, planA, 10);

    // Beta: 45 days old but paid.
    const beta = await createCustomer(pool, 'Beta Bakery');
    const betaSite = await createSite(pool, beta, 'Beta Main');
    const betaPlan = await createSitePlan(pool, betaSite, ownerAdmin.employeeId);
    await charge(betaSite, betaPlan, 45, 'paid');

    // Gamma: 50 days old and unpaid, covered by a general credit.
    const gamma = await createCustomer(pool, 'Gamma Grill');
    const gammaSite = await createSite(pool, gamma, 'Gamma Main');
    const gammaPlan = await createSitePlan(pool, gammaSite, ownerAdmin.employeeId);
    await charge(gammaSite, gammaPlan, 50);
    await pool.query(
      `insert into public.credit_notes (site_id, amount, reason, issued_by_employee_id)
       values ($1, 1180.00, 'זיכוי כללי', $2)`,
      [gammaSite, ownerAdmin.employeeId],
    );

    const data = await attention();

    expect(data.late_customers.count).toBe(1);
    expect(data.late_customers.items).toEqual([
      expect.objectContaining({
        customer_id: customerId,
        customer_name: 'Alpha Foods',
        overdue_amount: '1180.00',
        charge_count: 1,
      }),
    ]);
  });

  it('lists leads whose follow-up has passed, and not one due later, one won or one never scheduled', async () => {
    const by = officeStaff.employeeId;
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
    const nextWeek = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const overdue = await createLead(pool, by, {
      businessName: 'Late Cafe',
      nextFollowUpAt: yesterday,
    });
    await createLead(pool, by, { nextFollowUpAt: nextWeek });
    await createLead(pool, by, { stage: 'won', nextFollowUpAt: yesterday });
    await createLead(pool, by);

    const data = await attention();

    expect(ids(data.overdue_leads)).toEqual([overdue]);
    expect(data.overdue_leads.items[0]).toMatchObject({ business_name: 'Late Cafe', stage: 'new' });
  });

  it('leaves demonstration rows out when the owner turned the switch off', async () => {
    const real = await createSosRequest(pool, siteA, technician.employeeId);
    const demo = await createSosRequest(pool, siteB, technician.employeeId);
    await pool.query(`update public.sos_requests set is_demo = true where id = $1`, [demo]);

    expect(new Set(ids((await attention()).open_sos))).toEqual(new Set([real, demo]));

    await api.patch('/me/preferences', { show_demo_data: false }, { as: ownerAdmin.authUserId });
    expect(ids((await attention()).open_sos)).toEqual([real]);
  });
});
