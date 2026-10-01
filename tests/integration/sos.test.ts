import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { SOS_ARRIVAL_SLA_HOURS } from '@argaman/shared-types';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  assignVisit,
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * SOS: the emergency call-out.
 *
 * The cases below hold the three things STATE_MACHINES.md section 3 and ERD.md
 * section 6 are strict about: the arrival clock belongs to the server,
 * escalation is technician-initiated and nothing else, and a late arrival
 * flags a charge without anyone inventing an amount for it.
 */

interface SosRecord {
  id: string;
  site_id: string;
  assigned_employee_id: string;
  claimed_by_employee_id: string | null;
  escalated_to_employee_id: string | null;
  status: string;
  requested_at: string;
  arrival_target_at: string;
  claimed_at: string | null;
  technician_arrived_at: string | null;
  compensation_due: boolean;
  version: number;
  events?: { event_type: string; new_state: string | null }[];
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let otherTechnician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteEmployee: { customerUserId: string; authUserId: string };
let rivalOwner: { customerUserId: string; authUserId: string };

let siteId: string;
let bareSiteId: string;

const REQUESTED_AT = new Date('2026-09-10T06:00:00.000Z');

async function openSos(as: string, overrides: Record<string, unknown> = {}): Promise<SosRecord> {
  const response = await api.post(
    '/sos',
    { site_id: siteId, description: 'דליפת מים במטבח', ...overrides },
    { as, now: REQUESTED_AT },
  );
  return expectData<SosRecord>(response);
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
  senior = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician', { fullName: 'הטכנאי של האתר' });
  otherTechnician = await createEmployee(pool, 'technician', { fullName: 'טכנאי אחר' });

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  bareSiteId = await createSite(pool, customerId, 'Never visited');

  const planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  const visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-09' });
  await assignVisit(pool, visitId, technician.employeeId);

  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
    siteIds: [siteId, bareSiteId],
  });

  const rivalCustomerId = await createCustomer(pool, 'Deli');
  await createSite(pool, rivalCustomerId, 'Deli branch');
  rivalOwner = await createCustomerUser(pool, rivalCustomerId, 'primary_account_owner');
});

describe('opening a request', () => {
  it('routes to the site regular technician and sets the arrival clock from the server', async () => {
    const sos = await openSos(accountOwner.authUserId);

    expect(sos.status).toBe('open');
    expect(sos.assigned_employee_id).toBe(technician.employeeId);
    expect(sos.requested_at).toBe(REQUESTED_AT.toISOString());

    // Three hours after the request, computed here and not negotiable.
    const target = Date.parse(sos.arrival_target_at) - Date.parse(sos.requested_at);
    expect(target / 3_600_000).toBe(SOS_ARRIVAL_SLA_HOURS);
  });

  it('routes to the technician set on the site first, ahead of the visit history', async () => {
    // DECISIONS.md section 3 as amended 2026-09-29: the owner names the
    // technician who knows the site; the history is only the fallback.
    await pool.query(`update public.sites set default_technician_id = $1 where id = $2`, [
      otherTechnician.employeeId,
      siteId,
    ]);

    const sos = await openSos(accountOwner.authUserId);
    expect(sos.assigned_employee_id).toBe(otherTechnician.employeeId);
  });

  it('passes over a named technician who is no longer active, back to the history', async () => {
    const departed = await createEmployee(pool, 'technician', { fullName: 'טכנאי שעזב' });
    await pool.query(`update public.sites set default_technician_id = $1 where id = $2`, [
      departed.employeeId,
      siteId,
    ]);
    await pool.query(`update public.employees set status = 'disabled' where id = $1`, [
      departed.employeeId,
    ]);

    // A stale name would be reminded forever and never answer. The site's
    // visit history still knows who actually goes there.
    const sos = await openSos(accountOwner.authUserId);
    expect(sos.assigned_employee_id).toBe(technician.employeeId);
  });

  it('ignores an arrival time a caller tries to supply', async () => {
    const sos = await openSos(accountOwner.authUserId, {
      requested_at: '2020-01-01T00:00:00.000Z',
      arrival_target_at: '2020-01-01T00:00:00.000Z',
    });

    // A commitment measured from a time the caller chose is not a commitment.
    expect(sos.requested_at).toBe(REQUESTED_AT.toISOString());
  });

  it('lets a site employee raise one, because an emergency is not spend', async () => {
    const response = await api.post(
      '/sos',
      { site_id: siteId, description: 'שריפה קטנה' },
      { as: siteEmployee.authUserId },
    );
    expect(response.status).toBe(201);
  });

  it('lets the office open one on behalf of a customer and choose the technician', async () => {
    const response = await api.post(
      '/sos',
      {
        site_id: siteId,
        description: 'לקוח התקשר',
        assigned_employee_id: otherTechnician.employeeId,
      },
      { as: officeStaff.authUserId },
    );

    expect(expectData<SosRecord>(response).assigned_employee_id).toBe(otherTechnician.employeeId);
  });

  it('does not let a customer choose who is sent', async () => {
    const sos = await openSos(accountOwner.authUserId, {
      assigned_employee_id: otherTechnician.employeeId,
    });

    // Dispatch is the office's decision, not the caller's.
    expect(sos.assigned_employee_id).toBe(technician.employeeId);
  });

  it('opens a request at a site with no regular technician, unassigned rather than guessed', async () => {
    /*
     * The frozen decision. A site nobody has ever visited has no regular
     * technician, and the answer is not to refuse the emergency and not to
     * pick somebody: the request is created exactly as any other and left
     * unassigned, which is what places it in the office assignment queue.
     */
    const response = await api.post(
      '/sos',
      { site_id: bareSiteId, description: 'אתר חדש' },
      { as: accountOwner.authUserId },
    );

    const created = expectData<SosRecord>(response);
    expect(created.assigned_employee_id).toBeNull();
    expect(created.status).toBe('open');
    // The three-hour clock starts regardless. Waiting for a person to route it
    // does not pause the commitment the customer was given.
    expect(created.arrival_target_at).not.toBeNull();
  });

  it('lists an unassigned request as the office queue, and lets the office route it', async () => {
    const created = expectData<SosRecord>(
      await api.post(
        '/sos',
        { site_id: bareSiteId, description: 'ממתין לשיוך' },
        { as: accountOwner.authUserId },
      ),
    );

    const queue = expectData<{ items: SosRecord[] }>(
      await api.get('/sos?unassigned=1', { as: officeStaff.authUserId }),
    );
    expect(queue.items.map((item) => item.id)).toContain(created.id);

    const assigned = expectData<SosRecord>(
      await api.post(
        `/sos/${created.id}/assign`,
        { assigned_employee_id: otherTechnician.employeeId },
        { as: officeStaff.authUserId },
      ),
    );
    expect(assigned.assigned_employee_id).toBe(otherTechnician.employeeId);
    // Assignment is not a state transition: the request was already open and
    // stays open, because what was missing was a name and not a state.
    expect(assigned.status).toBe('open');

    const stillQueued = expectData<{ items: SosRecord[] }>(
      await api.get('/sos?unassigned=1', { as: officeStaff.authUserId }),
    );
    expect(stillQueued.items.map((item) => item.id)).not.toContain(created.id);
  });

  it('never lets a technician route an emergency that is not theirs', async () => {
    const created = expectData<SosRecord>(
      await api.post(
        '/sos',
        { site_id: bareSiteId, description: 'ממתין לשיוך' },
        { as: accountOwner.authUserId },
      ),
    );

    const response = await api.post(
      `/sos/${created.id}/assign`,
      { assigned_employee_id: otherTechnician.employeeId },
      { as: technician.authUserId },
    );

    // The technician's grant is own-scope (DECISIONS.md section 3, amended):
    // they pass on the call routed to them, and route nobody else's. This
    // call is unassigned — the office's queue, not theirs.
    expect(response.status).toBe(403);
    expect(errorCode(response)).toBe('FORBIDDEN');
  });

  it('lets the regular technician pass their open call on, telling only the new technician', async () => {
    // DECISIONS.md section 3 (amended 2026-09-29): when the regular
    // technician cannot take it, they pass it on through the same manual
    // assignment. Not a state transition — the three-hour clock stays put.
    const sos = await openSos(accountOwner.authUserId);
    expect(sos.assigned_employee_id).toBe(technician.employeeId);

    const passed = expectData<SosRecord>(
      await api.post(
        `/sos/${sos.id}/assign`,
        { assigned_employee_id: otherTechnician.employeeId, note: 'אני רחוק, חברי קרוב' },
        { as: technician.authUserId },
      ),
    );
    expect(passed.assigned_employee_id).toBe(otherTechnician.employeeId);
    expect(passed.status).toBe('open');
    expect(passed.arrival_target_at).toBe(sos.arrival_target_at);

    // The one passed to is told directly; the broadcast to seniors and
    // management is not repeated.
    const { rows } = await pool.query<{ recipient_employee_id: string }>(
      `select distinct d.recipient_employee_id
         from public.notification_deliveries d
         join public.business_events e on e.id = d.business_event_id
        where e.related_entity_id = $1
          and e.event_type = 'sos_created'
          and (e.payload ->> 'manual_assignment')::boolean is true`,
      [sos.id],
    );
    expect(rows.map((row) => row.recipient_employee_id)).toEqual([otherTechnician.employeeId]);
  });

  it('stops the pass-on once the call is no longer open, even for its own technician', async () => {
    const sos = await openSos(accountOwner.authUserId);
    await api.post(`/sos/${sos.id}/claim`, {}, { as: technician.authUserId });

    const response = await api.post(
      `/sos/${sos.id}/assign`,
      { assigned_employee_id: otherTechnician.employeeId },
      { as: technician.authUserId },
    );

    // Claimed is being worked; leaving it goes through escalation, with its
    // journal and its re-broadcast, not through a quiet reassignment.
    expect(response.status).toBe(403);
    expect(errorCode(response)).toBe('FORBIDDEN');
  });

  it('writes a manual assignment to the journal as its own event', async () => {
    const created = expectData<SosRecord>(
      await api.post(
        '/sos',
        { site_id: bareSiteId, description: 'ממתין לשיוך' },
        { as: accountOwner.authUserId },
      ),
    );
    await api.post(
      `/sos/${created.id}/assign`,
      { assigned_employee_id: otherTechnician.employeeId },
      { as: officeStaff.authUserId },
    );

    const detail = expectData<SosRecord>(
      await api.get(`/sos/${created.id}`, { as: ownerAdmin.authUserId }),
    );
    // Doc 2 section 8 keeps the journal as a history a person reads back. A
    // call routed by hand is not a call opened twice.
    expect(detail.events?.map((event) => event.event_type)).toEqual(['created', 'assigned']);
  });

  it('refuses a technician, who claims rather than opens', async () => {
    const response = await api.post(
      '/sos',
      { site_id: siteId, description: 'לא אמור להיפתח' },
      { as: technician.authUserId },
    );
    expect(response.status).toBe(403);
  });

  it('refuses another customer outright', async () => {
    const response = await api.post(
      '/sos',
      { site_id: siteId, description: 'לא שלי' },
      { as: rivalOwner.authUserId },
    );
    expect(response.status).toBe(403);
    expect(errorCode(response)).toBe('CROSS_TENANT_ACCESS_DENIED');
  });

  it('broadcasts to the routed technician, every senior and management', async () => {
    const sos = await openSos(accountOwner.authUserId);

    const { rows } = await pool.query<{ recipient_employee_id: string; channel: string }>(
      `select d.recipient_employee_id, d.channel::text as channel
         from public.notification_deliveries d
         join public.business_events e on e.id = d.business_event_id
        where e.related_entity_id = $1 and e.event_type = 'sos_created'`,
      [sos.id],
    );

    const recipients = new Set(rows.map((row) => row.recipient_employee_id));
    expect(recipients).toContain(technician.employeeId);
    expect(recipients).toContain(senior.employeeId);
    expect(recipients).toContain(ownerAdmin.employeeId);
    // The office is not on call; they see it on the board.
    expect(recipients).not.toContain(officeStaff.employeeId);

    // Every channel the contract names gets a delivery row, even before the
    // providers behind them exist.
    expect(new Set(rows.map((row) => row.channel))).toEqual(
      new Set(['in_app', 'push', 'whatsapp']),
    );
  });

  it('writes the opening event to the escalation journal', async () => {
    const sos = await openSos(accountOwner.authUserId);

    const detail = expectData<SosRecord>(
      await api.get(`/sos/${sos.id}`, { as: ownerAdmin.authUserId }),
    );
    expect(detail.events?.map((event) => event.event_type)).toEqual(['created']);
  });
});

describe('claiming', () => {
  it('lets the routed technician take their own call', async () => {
    const sos = await openSos(accountOwner.authUserId);

    const claimed = expectData<SosRecord>(
      await api.post(`/sos/${sos.id}/claim`, {}, { as: technician.authUserId }),
    );

    expect(claimed.status).toBe('claimed');
    expect(claimed.claimed_by_employee_id).toBe(technician.employeeId);
  });

  it('refuses a technician the call was not routed to', async () => {
    const sos = await openSos(accountOwner.authUserId);

    const response = await api.post(`/sos/${sos.id}/claim`, {}, { as: otherTechnician.authUserId });

    expect(response.status).toBe(403);
  });

  it('lets a senior technician take any call, which is how an escalation is picked up', async () => {
    const sos = await openSos(accountOwner.authUserId);

    const response = await api.post(`/sos/${sos.id}/claim`, {}, { as: senior.authUserId });

    expect(response.status).toBe(200);
  });

  it('refuses management, who view only', async () => {
    const sos = await openSos(accountOwner.authUserId);

    const response = await api.post(`/sos/${sos.id}/claim`, {}, { as: ownerAdmin.authUserId });

    expect(response.status).toBe(403);
    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });
});

describe('escalation', () => {
  async function claimedByTechnician(): Promise<SosRecord> {
    const sos = await openSos(accountOwner.authUserId);
    return expectData<SosRecord>(
      await api.post(`/sos/${sos.id}/claim`, {}, { as: technician.authUserId }),
    );
  }

  it('is available to the technician holding the call', async () => {
    const sos = await claimedByTechnician();

    const escalated = expectData<SosRecord>(
      await api.post(
        `/sos/${sos.id}/escalate`,
        { reason: 'נדרש ציוד מיוחד' },
        { as: technician.authUserId },
      ),
    );

    expect(escalated.status).toBe('escalated');
  });

  it('is refused to management, however senior', async () => {
    const sos = await claimedByTechnician();

    const response = await api.post(
      `/sos/${sos.id}/escalate`,
      { reason: 'החלטת הנהלה' },
      { as: ownerAdmin.authUserId },
    );

    expect(response.status).toBe(403);
  });

  it('is refused to a technician who is not the one holding the call', async () => {
    // Routed to this technician, but a senior got there first. Escalation
    // belongs to whoever is actually working it.
    const sos = await openSos(accountOwner.authUserId);
    await api.post(`/sos/${sos.id}/claim`, {}, { as: senior.authUserId });

    const response = await api.post(
      `/sos/${sos.id}/escalate`,
      { reason: 'לא שלי' },
      { as: technician.authUserId },
    );

    expect(errorCode(response)).toBe('SOS_ESCALATION_REQUIRES_CLAIM');
  });

  it('cannot skip the claim: an untaken call has no handler to escalate it', async () => {
    const sos = await openSos(accountOwner.authUserId);

    const response = await api.post(
      `/sos/${sos.id}/escalate`,
      { reason: 'מוקדם מדי' },
      { as: technician.authUserId },
    );

    // STATE_MACHINES.md section 3 has no open -> escalated edge at all, so the
    // machine refuses this before the question of who is asking arises.
    expect(errorCode(response)).toBe('INVALID_STATUS_TRANSITION');
  });

  it('re-broadcasts, because a silent escalation is nobody coming', async () => {
    const sos = await claimedByTechnician();
    await api.post(
      `/sos/${sos.id}/escalate`,
      { reason: 'נדרש בכיר' },
      { as: technician.authUserId },
    );

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count
         from public.notification_deliveries d
         join public.business_events e on e.id = d.business_event_id
        where e.related_entity_id = $1 and e.event_type = 'sos_escalated'`,
      [sos.id],
    );
    expect(Number(rows[0]!.count)).toBeGreaterThan(0);
  });

  it('hands the call to the senior who picks it up', async () => {
    const sos = await claimedByTechnician();
    await api.post(
      `/sos/${sos.id}/escalate`,
      { reason: 'נדרש בכיר' },
      { as: technician.authUserId },
    );

    const claimed = expectData<SosRecord>(
      await api.post(`/sos/${sos.id}/claim`, {}, { as: senior.authUserId }),
    );

    expect(claimed.status).toBe('claimed');
    expect(claimed.escalated_to_employee_id).toBe(senior.employeeId);
    // The original routing stays visible for the audit trail.
    expect(claimed.assigned_employee_id).toBe(technician.employeeId);
  });
});

describe('arrival and the compensation flag', () => {
  async function enRoute(): Promise<SosRecord> {
    const sos = await openSos(accountOwner.authUserId);
    await api.post(`/sos/${sos.id}/claim`, {}, { as: technician.authUserId });
    return expectData<SosRecord>(
      await api.patch(
        `/sos/${sos.id}/status`,
        { status: 'en_route' },
        { as: technician.authUserId },
      ),
    );
  }

  it('does not flag an arrival inside the window', async () => {
    const sos = await enRoute();

    const arrived = expectData<SosRecord>(
      await api.post(
        `/sos/${sos.id}/arrived`,
        {},
        // Two hours after the request: inside the three-hour commitment.
        { as: technician.authUserId, now: new Date(REQUESTED_AT.getTime() + 2 * 3_600_000) },
      ),
    );

    expect(arrived.technician_arrived_at).not.toBeNull();
    expect(arrived.compensation_due).toBe(false);
  });

  it('flags an arrival from the fourth hour onward', async () => {
    const sos = await enRoute();

    const arrived = expectData<SosRecord>(
      await api.post(
        `/sos/${sos.id}/arrived`,
        {},
        { as: technician.authUserId, now: new Date(REQUESTED_AT.getTime() + 4 * 3_600_000) },
      ),
    );

    expect(arrived.compensation_due).toBe(true);
  });

  it('never puts an amount on the flag, which is a judgement per incident', async () => {
    const sos = await enRoute();
    const arrived = expectData<SosRecord>(
      await api.post(
        `/sos/${sos.id}/arrived`,
        {},
        { as: technician.authUserId, now: new Date(REQUESTED_AT.getTime() + 5 * 3_600_000) },
      ),
    );

    expect(arrived.compensation_due).toBe(true);
    expect(JSON.stringify(arrived)).not.toContain('compensation_amount');
  });

  it('records arrival once, so a replayed sync does not move the time', async () => {
    const sos = await enRoute();
    const first = expectData<SosRecord>(
      await api.post(
        `/sos/${sos.id}/arrived`,
        {},
        { as: technician.authUserId, now: new Date(REQUESTED_AT.getTime() + 2 * 3_600_000) },
      ),
    );

    const second = expectData<SosRecord>(
      await api.post(
        `/sos/${sos.id}/arrived`,
        {},
        { as: technician.authUserId, now: new Date(REQUESTED_AT.getTime() + 9 * 3_600_000) },
      ),
    );

    expect(second.technician_arrived_at).toBe(first.technician_arrived_at);
    expect(second.compensation_due).toBe(false);
  });
});

describe('reading', () => {
  it('shows a technician only the calls they are part of', async () => {
    await openSos(accountOwner.authUserId);

    const mine = expectData<{ items: SosRecord[] }>(
      await api.get('/sos', { as: technician.authUserId }),
    );
    const theirs = expectData<{ items: SosRecord[] }>(
      await api.get('/sos', { as: otherTechnician.authUserId }),
    );

    expect(mine.items).toHaveLength(1);
    expect(theirs.items).toEqual([]);
  });

  it('shows the office and management everything', async () => {
    await openSos(accountOwner.authUserId);

    for (const actor of [officeStaff, ownerAdmin, senior]) {
      const data = expectData<{ items: SosRecord[] }>(
        await api.get('/sos', { as: actor.authUserId }),
      );
      expect(data.items).toHaveLength(1);
    }
  });

  it('shows the customer their own emergency and nobody else', async () => {
    await openSos(accountOwner.authUserId);

    const mine = expectData<{ items: SosRecord[] }>(
      await api.get('/sos', { as: accountOwner.authUserId }),
    );
    const rival = expectData<{ items: SosRecord[] }>(
      await api.get('/sos', { as: rivalOwner.authUserId }),
    );

    expect(mine.items).toHaveLength(1);
    expect(rival.items).toEqual([]);
  });

  it('keeps the escalation journal on the staff side of the API', async () => {
    const sos = await openSos(accountOwner.authUserId);
    await api.post(`/sos/${sos.id}/claim`, {}, { as: technician.authUserId });
    await api.post(
      `/sos/${sos.id}/escalate`,
      { reason: 'נדרש ציוד' },
      { as: technician.authUserId },
    );

    const staffView = expectData<SosRecord>(
      await api.get(`/sos/${sos.id}`, { as: ownerAdmin.authUserId }),
    );
    const customerView = expectData<SosRecord>(
      await api.get(`/sos/${sos.id}`, { as: accountOwner.authUserId }),
    );

    /*
     * `sos_escalation_log` has no customer-side RLS policy: the data layer
     * refuses it to both customer roles. The API is the second, independent
     * half of the same enforcement, so it must refuse it too — otherwise a
     * customer reading their own emergency would be handed Argaman's internal
     * record of who the call was passed to and why. The request's own
     * timestamps, which the customer app builds its timeline from, still come
     * back on both.
     */
    expect(staffView.events?.length).toBeGreaterThan(1);
    expect(customerView.events).toEqual([]);
    expect(customerView.status).toBe('escalated');
    expect(customerView.claimed_at).not.toBeNull();
  });

  it('filters to the calls still needing somebody', async () => {
    const sos = await openSos(accountOwner.authUserId);
    await api.post(`/sos/${sos.id}/claim`, {}, { as: technician.authUserId });
    // Closing takes documentation since finding 4 (2026-10-01): the note is
    // the treatment record here, as the staff screen supplies it.
    await api.patch(
      `/sos/${sos.id}/status`,
      { status: 'resolved', note: 'הדליפה נסגרה והאזור יובש.' },
      { as: technician.authUserId },
    );

    const open = expectData<{ items: SosRecord[] }>(
      await api.get('/sos?open_only=true', { as: officeStaff.authUserId }),
    );
    expect(open.items).toEqual([]);
  });

  it('names the routed technician on the list and on the single call (round 2c)', async () => {
    const sos = await openSos(accountOwner.authUserId);

    // "שויכה ל" shows a person, not an id — the closed_by_name pattern.
    const list = expectData<{ items: (SosRecord & { assigned_employee_name: string | null })[] }>(
      await api.get('/sos', { as: officeStaff.authUserId }),
    );
    expect(list.items[0]!.assigned_employee_name).toBe('הטכנאי של האתר');

    const single = expectData<SosRecord & { assigned_employee_name: string | null }>(
      await api.get(`/sos/${sos.id}`, { as: officeStaff.authUserId }),
    );
    expect(single.assigned_employee_name).toBe('הטכנאי של האתר');
  });

  it('carries a null name for a call nobody was routed to', async () => {
    const created = await openSos(accountOwner.authUserId, { site_id: bareSiteId });

    const single = expectData<SosRecord & { assigned_employee_name: string | null }>(
      await api.get(`/sos/${created.id}`, { as: officeStaff.authUserId }),
    );
    expect(single.assigned_employee_id).toBeNull();
    expect(single.assigned_employee_name).toBeNull();
  });
});

describe('the state machine', () => {
  it('refuses a jump straight to en route', async () => {
    const sos = await openSos(accountOwner.authUserId);

    const response = await api.patch(
      `/sos/${sos.id}/status`,
      { status: 'en_route' },
      { as: technician.authUserId },
    );

    expect(errorCode(response)).toBe('INVALID_STATUS_TRANSITION');
  });

  it('refuses to reopen a resolved call', async () => {
    const sos = await openSos(accountOwner.authUserId);
    await api.post(`/sos/${sos.id}/claim`, {}, { as: technician.authUserId });
    await api.patch(`/sos/${sos.id}/status`, { status: 'resolved' }, { as: technician.authUserId });

    const response = await api.patch(
      `/sos/${sos.id}/status`,
      { status: 'claimed' },
      { as: technician.authUserId },
    );

    expect(response.status).toBeGreaterThanOrEqual(400);
  });

  it('conflicts on a stale version, with the current state attached', async () => {
    const sos = await openSos(accountOwner.authUserId);
    await api.post(`/sos/${sos.id}/claim`, {}, { as: senior.authUserId });

    const response = await api.patch(
      `/sos/${sos.id}/status`,
      { status: 'en_route', expected_version: sos.version },
      { as: senior.authUserId },
    );

    expect(errorCode(response)).toBe('VERSION_CONFLICT');
    const current = (response.body as { error: { current: SosRecord } }).error.current;
    expect(current.status).toBe('claimed');
  });
});

/**
 * Closing a call with a reason (DECISIONS.md section 30, 2026-09-24).
 *
 * The owner could not close a call nobody took: resolving was the claim
 * authority, which management does not hold, so such a call stayed open for
 * ever. Management may now close any call not yet closed, and the reason is
 * the journal line of the closure.
 */
describe('closing a call without service', () => {
  /*
   * DECISIONS.md sections 30 and 33. A call closed by management is not
   * "resolved": nobody did the work. It ends in closed_without_service, keeps
   * who, when and why, keeps a missed arrival target on the record, and is
   * never billed. Nothing invents an arrival, a working time or a charge.
   */
  async function close(sosId: string, as: string, body: Record<string, unknown>) {
    return api.post(`/sos/${sosId}/close`, body, { as });
  }

  interface Closed extends SosRecord {
    closed_at: string | null;
    closed_by_employee_id: string | null;
    closed_by_name: string | null;
    closure_reason: string | null;
    arrival_target_missed: boolean | null;
    resolved_at?: string | null;
  }

  it('ends a call nobody took as closed without service, with who, when and why', async () => {
    const sos = await openSos(accountOwner.authUserId);

    const closed = expectData<Closed>(
      await close(sos.id, ownerAdmin.authUserId, { reason: 'הלקוח תיקן בעצמו' }),
    );
    expect(closed.status).toBe('closed_without_service');
    expect(closed).toMatchObject({
      closed_by_employee_id: ownerAdmin.employeeId,
      closure_reason: 'הלקוח תיקן בעצמו',
      technician_arrived_at: null,
    });
    expect(closed.closed_at).not.toBeNull();
    // Not handled: no resolution time is invented.
    expect(closed.resolved_at ?? null).toBeNull();

    const detail = expectData<
      Omit<SosRecord, 'events'> & { events: { event_type: string; detail: string }[] }
    >(await api.get(`/sos/${sos.id}`, { as: ownerAdmin.authUserId }));
    const closure = detail.events.find((event) => event.event_type === 'closed_without_service');
    expect(closure?.detail).toBe('הלקוח תיקן בעצמו');
    expect(detail.events.some((event) => event.event_type === 'resolved')).toBe(false);
  });

  it('keeps a missed arrival target on the record', async () => {
    const sos = await openSos(accountOwner.authUserId);
    // Opened at REQUESTED_AT in 2026-09-10; its three-hour target is long past.
    const closed = expectData<Closed>(
      await close(sos.id, ownerAdmin.authUserId, { reason: 'לא היה טכנאי זמין' }),
    );
    expect(closed.arrival_target_missed).toBe(true);
  });

  it('is never billed, and never reported as a call waiting for an arrival', async () => {
    const sos = await openSos(accountOwner.authUserId);
    expectData(await close(sos.id, ownerAdmin.authUserId, { reason: 'כפילות' }));

    const run = expectData<{ issued: { source_id: string }[]; problems: { source_id: string }[] }>(
      await api.post('/billing/run', {}, { as: ownerAdmin.authUserId }),
    );
    expect(run.issued.map((charge) => charge.source_id)).not.toContain(sos.id);
    expect(run.problems.map((problem) => problem.source_id)).not.toContain(sos.id);
  });

  it('lets management close a claimed call too, still without service', async () => {
    const sos = await openSos(accountOwner.authUserId);
    expectData(await api.post(`/sos/${sos.id}/claim`, {}, { as: technician.authUserId }));

    const closed = expectData<Closed>(
      await close(sos.id, ownerAdmin.authUserId, { reason: 'טופל בטלפון' }),
    );
    expect(closed.status).toBe('closed_without_service');
  });

  it('cannot be reached through the status route, which has no reason', async () => {
    const sos = await openSos(accountOwner.authUserId);
    expectData(await api.post(`/sos/${sos.id}/claim`, {}, { as: technician.authUserId }));

    const response = await api.patch(
      `/sos/${sos.id}/status`,
      { status: 'closed_without_service' },
      { as: technician.authUserId },
    );
    expect(response.status).toBe(403);
  });

  it('the database refuses a closed call without its record, and a resolved call with nobody behind it', async () => {
    const other = await openSos(accountOwner.authUserId);
    await expect(
      pool.query(
        `update public.sos_requests set status = 'resolved', resolved_at = now() where id = $1`,
        [other.id],
      ),
    ).rejects.toThrow(/sos_requests_claimed_has_handler/);
    await expect(
      pool.query(
        `update public.sos_requests
            set status = 'closed_without_service', closed_by_employee_id = $2
          where id = $1`,
        [other.id, ownerAdmin.employeeId],
      ),
    ).rejects.toThrow(/sos_requests_closed_has_record/);
  });

  it('refuses a closure without a reason', async () => {
    const sos = await openSos(accountOwner.authUserId);

    expect(errorCode(await close(sos.id, ownerAdmin.authUserId, { reason: '  ' }))).toBe(
      'VALIDATION_FAILED',
    );
    expect(errorCode(await close(sos.id, ownerAdmin.authUserId, {}))).toBe('VALIDATION_FAILED');
  });

  it('lets the technician working the call close it, and nobody else on the floor', async () => {
    const sos = await openSos(accountOwner.authUserId);

    expect(errorCode(await close(sos.id, officeStaff.authUserId, { reason: 'x' }))).toBe(
      'ROLE_NOT_PERMITTED',
    );
    expect(await close(sos.id, otherTechnician.authUserId, { reason: 'x' })).toMatchObject({
      status: 403,
    });
    // Routed to them but not yet taken: they are not working it.
    expect((await close(sos.id, technician.authUserId, { reason: 'x' })).status).toBe(403);

    expectData(await api.post(`/sos/${sos.id}/claim`, {}, { as: technician.authUserId }));
    const closed = expectData<Closed>(
      await close(sos.id, technician.authUserId, { reason: 'הלקוח ביטל בטלפון' }),
    );
    expect(closed.status).toBe('closed_without_service');
  });

  it('refuses a customer, and a call already closed', async () => {
    const sos = await openSos(accountOwner.authUserId);
    expect((await close(sos.id, accountOwner.authUserId, { reason: 'x' })).status).toBe(403);

    expectData(await close(sos.id, ownerAdmin.authUserId, { reason: 'נסגרה' }));
    const again = await close(sos.id, ownerAdmin.authUserId, { reason: 'שוב' });
    expect(again.status).toBeGreaterThanOrEqual(400);
  });
});
