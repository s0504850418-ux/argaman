import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
  createCustomer,
  createEmployee,
  createSite,
  createSitePlan,
  createTicket,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Round 2c part ד.6 — the technician's own ticket, and what happens to it
 * when the visit ends unfinished.
 *
 * Creation: a technician or senior may open a ticket ONLY for the site of a
 * visit assigned to them that is currently in progress, and the ticket lands
 * on that visit. Everything else is refused exactly as before.
 *
 * Carry-over: completing a visit moves the technician-created tickets still
 * `incomplete` to the site's next scheduled visit, keeping the technician's
 * note, as a system act with history and audit. With no future visit, or for
 * an office-created ticket, nothing moves — the office-decision flow of
 * STATE_MACHINES.md section 1 stands.
 */

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let otherTechnician: { employeeId: string; authUserId: string };

let siteId: string;
let otherSiteId: string;
let planId: string;

interface TicketRead {
  id: string;
  status: string;
  visit_id: string | null;
  incomplete_reason: string | null;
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
  technician = await createEmployee(pool, 'technician', { fullName: 'טכנאי בשטח' });
  senior = await createEmployee(pool, 'senior_technician', { fullName: 'טכנאי בכיר' });
  otherTechnician = await createEmployee(pool, 'technician', { fullName: 'טכנאי אחר' });

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  otherSiteId = await createSite(pool, customerId, 'Second branch');
  planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
});

async function runningVisitFor(employeeId: string, atSiteId = siteId): Promise<string> {
  const visitId = await createVisit(pool, atSiteId, planId, { status: 'in_progress' });
  await assignVisit(pool, visitId, employeeId);
  return visitId;
}

async function createAs(as: string, body: Record<string, unknown> = {}) {
  return api.post('/tickets', { site_id: siteId, title: 'סתימה בכיור', ...body }, { as });
}

describe('a technician opening a ticket (part ד.6)', () => {
  it('is allowed on the site of their own visit in progress, and the ticket lands on that visit', async () => {
    const visitId = await runningVisitFor(technician.employeeId);

    const response = await createAs(technician.authUserId);

    expect(response.status).toBe(201);
    const ticket = expectData<TicketRead>(response);
    expect(ticket.status).toBe('assigned_to_visit');
    expect(ticket.visit_id).toBe(visitId);
  });

  it('is allowed for a senior technician under the same own-scope', async () => {
    const visitId = await runningVisitFor(senior.employeeId);

    const ticket = expectData<TicketRead>(await createAs(senior.authUserId));
    expect(ticket.visit_id).toBe(visitId);
  });

  it('is refused while their visit at the site is only scheduled', async () => {
    const visitId = await createVisit(pool, siteId, planId, { status: 'scheduled' });
    await assignVisit(pool, visitId, technician.employeeId);

    expect(errorCode(await createAs(technician.authUserId))).toBe('FORBIDDEN');
  });

  it('is refused once their visit at the site is completed', async () => {
    const visitId = await createVisit(pool, siteId, planId, { status: 'completed' });
    await assignVisit(pool, visitId, technician.employeeId);

    expect(errorCode(await createAs(technician.authUserId))).toBe('FORBIDDEN');
  });

  it("is refused when the running visit is somebody else's", async () => {
    await runningVisitFor(otherTechnician.employeeId);

    expect(errorCode(await createAs(technician.authUserId))).toBe('FORBIDDEN');
  });

  it('is refused for a site other than the one they are working at', async () => {
    await runningVisitFor(technician.employeeId);

    const response = await createAs(technician.authUserId, { site_id: otherSiteId });
    expect(errorCode(response)).toBe('FORBIDDEN');
  });

  it('cannot aim the ticket at a different visit than the one they are on', async () => {
    await runningVisitFor(technician.employeeId);
    const futureVisit = await createVisit(pool, siteId, planId, { scheduledDate: '2026-12-01' });

    const response = await createAs(technician.authUserId, { visit_id: futureVisit });
    expect(errorCode(response)).toBe('FORBIDDEN');
  });
});

describe('the carry-over when a visit completes (part ד.6 continuation)', () => {
  /** A technician-created ticket on a running visit, closed as incomplete. */
  async function incompleteTechnicianTicket(visitId: string): Promise<string> {
    const ticket = expectData<TicketRead>(await createAs(technician.authUserId));
    expect(ticket.visit_id).toBe(visitId);
    expectData(
      await api.patch(
        `/tickets/${ticket.id}/status`,
        { status: 'in_progress' },
        { as: technician.authUserId },
      ),
    );
    expectData(
      await api.patch(
        `/tickets/${ticket.id}/status`,
        { status: 'incomplete', incomplete_reason: 'חסר חלק חילוף' },
        { as: technician.authUserId },
      ),
    );
    return ticket.id;
  }

  async function completeVisit(visitId: string): Promise<void> {
    expectData(
      await api.patch(
        `/visits/${visitId}/status`,
        { status: 'completed' },
        { as: technician.authUserId },
      ),
    );
  }

  it('moves the ticket to the next scheduled visit, keeping the technician note', async () => {
    const visitId = await runningVisitFor(technician.employeeId);
    const nextVisitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-12-01' });
    const ticketId = await incompleteTechnicianTicket(visitId);

    await completeVisit(visitId);

    const ticket = expectData<TicketRead>(
      await api.get(`/tickets/${ticketId}`, { as: ownerAdmin.authUserId }),
    );
    expect(ticket.status).toBe('assigned_to_visit');
    expect(ticket.visit_id).toBe(nextVisitId);
    // The technician's incomplete note travels with the work.
    expect(ticket.incomplete_reason).toBe('חסר חלק חילוף');

    // History and audit as usual, written as the completing request's actor.
    const history = await pool.query<{ from_status: string; to_status: string; note: string }>(
      `select from_status::text as from_status, to_status::text as to_status, note
         from public.ticket_status_history
        where ticket_id = $1 and from_status = 'incomplete'
        order by changed_at desc limit 1`,
      [ticketId],
    );
    expect(history.rows[0]).toMatchObject({
      from_status: 'incomplete',
      to_status: 'assigned_to_visit',
    });
    const audit = await pool.query<{ new_value: { carried_from_visit_id?: string } }>(
      `select new_value from public.audit_log
        where entity_id = $1 and action = 'ticket.status_changed'
        order by occurred_at desc limit 1`,
      [ticketId],
    );
    expect(audit.rows[0]!.new_value.carried_from_visit_id).toBe(visitId);
  });

  it('tells the client where the ticket came from: carried_from_visit_id on the visit read', async () => {
    const visitId = await runningVisitFor(technician.employeeId);
    const nextVisitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-12-01' });
    const ticketId = await incompleteTechnicianTicket(visitId);

    await completeVisit(visitId);

    const nextVisit = expectData<{
      tickets: { id: string; carried_from_visit_id: string | null }[];
    }>(await api.get(`/visits/${nextVisitId}`, { as: ownerAdmin.authUserId }));
    const carried = nextVisit.tickets.find((ticket) => ticket.id === ticketId);
    expect(carried?.carried_from_visit_id).toBe(visitId);

    // The single-ticket read says the same, so the tag survives an online
    // refresh of the ticket screen (a customer is not told — internal history).
    const single = expectData<{ carried_from_visit_id: string | null }>(
      await api.get(`/tickets/${ticketId}`, { as: ownerAdmin.authUserId }),
    );
    expect(single.carried_from_visit_id).toBe(visitId);

    // A ticket that was never carried says so with a null.
    const fresh = await createTicket(pool, siteId, {
      visitId: nextVisitId,
      status: 'assigned_to_visit',
      createdByEmployeeId: officeStaff.employeeId,
      title: 'קריאה רגילה',
    });
    const again = expectData<{
      tickets: { id: string; carried_from_visit_id: string | null }[];
    }>(await api.get(`/visits/${nextVisitId}`, { as: ownerAdmin.authUserId }));
    expect(again.tickets.find((ticket) => ticket.id === fresh)?.carried_from_visit_id).toBeNull();
  });

  it('leaves the ticket in the office-decision flow when no future visit exists', async () => {
    const visitId = await runningVisitFor(technician.employeeId);
    const ticketId = await incompleteTechnicianTicket(visitId);

    await completeVisit(visitId);

    const ticket = expectData<TicketRead>(
      await api.get(`/tickets/${ticketId}`, { as: ownerAdmin.authUserId }),
    );
    expect(ticket.status).toBe('incomplete');
    expect(ticket.visit_id).toBe(visitId);
  });

  it('never touches an office-created incomplete ticket', async () => {
    const visitId = await runningVisitFor(technician.employeeId);
    await createVisit(pool, siteId, planId, { scheduledDate: '2026-12-01' });
    const officeTicketId = await createTicket(pool, siteId, {
      visitId,
      status: 'assigned_to_visit',
      createdByEmployeeId: officeStaff.employeeId,
      title: 'קריאה של המשרד',
    });
    await pool.query(
      `update public.tickets set status = 'incomplete', incomplete_reason = 'ממתין להחלטה'
        where id = $1`,
      [officeTicketId],
    );

    await completeVisit(visitId);

    const ticket = expectData<TicketRead>(
      await api.get(`/tickets/${officeTicketId}`, { as: ownerAdmin.authUserId }),
    );
    // Deciding what happens to it stays management's, exactly as before.
    expect(ticket.status).toBe('incomplete');
    expect(ticket.visit_id).toBe(visitId);
  });
});
