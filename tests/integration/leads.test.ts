import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createPool } from '../helpers/database.ts';
import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createLead,
  createSite,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * CRM leads, against the real database.
 *
 * Four properties carry this module, and every case below is one of them:
 *
 *   * **A lead is not a customer.** It has no site, no tenant and no customer
 *     role that can reach it, at the API or in the database.
 *   * **The pipeline is an order.** Forward or out to `lost`; never backwards,
 *     and never out of an outcome.
 *   * **Winning is not converting.** Conversion is a separate act, explicit,
 *     idempotent and transactional, and there is exactly one customer store on
 *     the other side of it.
 *   * **Every act is its own act**, so the timeline can answer who did what.
 */

interface LeadShape {
  id: string;
  business_name: string;
  contact_name: string | null;
  phone: string | null;
  stage: string;
  source: string;
  assigned_employee_id: string | null;
  next_follow_up_at: string | null;
  follow_up_bucket: string;
  lost_reason: string | null;
  converted_customer_id: string | null;
  converted_site_id: string | null;
  converted_at: string | null;
  version: number;
}

interface LeadDetailShape extends LeadShape {
  activities: { activity_type: string; body: string | null; actor_name: string | null }[];
  quotes: { id: string; outcome: string; site_id: string | null }[];
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let seniorTechnician: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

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

  const customerId = await createCustomer(pool, 'לקוח קיים');
  await createSite(pool, customerId, 'סניף קיים');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

async function openLead(as: string, body: Record<string, unknown> = {}): Promise<LeadShape> {
  return expectData<LeadShape>(
    await api.post('/leads', { business_name: 'מאפיית הבוקר', ...body }, { as }),
  );
}

describe('creating a lead', () => {
  it('needs nothing but a name, because a conversation may start with nothing else', async () => {
    const lead = await openLead(officeStaff.authUserId);

    expect(lead.business_name).toBe('מאפיית הבוקר');
    expect(lead.stage).toBe('new');
    expect(lead.assigned_employee_id).toBeNull();
    expect(lead.follow_up_bucket).toBe('none');
  });

  it('refuses a lead with no name at all', async () => {
    const response = await api.post(
      '/leads',
      { business_name: '  ' },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('writes the timeline entry that starts the history', async () => {
    const lead = await openLead(officeStaff.authUserId);

    const detail = expectData<LeadDetailShape>(
      await api.get(`/leads/${lead.id}`, { as: officeStaff.authUserId }),
    );
    expect(detail.activities.map((entry) => entry.activity_type)).toEqual(['created']);
  });

  it('records an assignment made at creation as its own entry', async () => {
    const lead = await openLead(officeStaff.authUserId, {
      assigned_employee_id: officeStaff.employeeId,
      next_follow_up_at: '2026-09-20T09:00:00.000Z',
    });

    const detail = expectData<LeadDetailShape>(
      await api.get(`/leads/${lead.id}`, { as: officeStaff.authUserId }),
    );
    expect(new Set(detail.activities.map((entry) => entry.activity_type))).toEqual(
      new Set(['created', 'assignment_changed', 'follow_up_scheduled']),
    );
  });

  it('refuses an assignment to somebody who is not an active employee', async () => {
    const gone = await createEmployee(pool, 'technician', { status: 'disabled' });

    const response = await api.post(
      '/leads',
      { business_name: 'מאפייה', assigned_employee_id: gone.employeeId },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('replays rather than duplicating when the same request arrives twice', async () => {
    const key = 'aaaaaaaa-1111-4111-8111-111111111111';
    const first = expectData<LeadShape>(
      await api.post(
        '/leads',
        { business_name: 'מאפייה' },
        { as: officeStaff.authUserId, idempotencyKey: key },
      ),
    );
    const second = expectData<LeadShape>(
      await api.post(
        '/leads',
        { business_name: 'מאפייה' },
        { as: officeStaff.authUserId, idempotencyKey: key },
      ),
    );

    expect(second.id).toBe(first.id);
    const list = expectData<{ items: LeadShape[] }>(
      await api.get('/leads', { as: officeStaff.authUserId }),
    );
    expect(list.items).toHaveLength(1);
  });
});

describe('who may work a lead', () => {
  it('serves management and the office', async () => {
    for (const actor of [ownerAdmin, officeStaff]) {
      const response = await api.get('/leads', { as: actor.authUserId });
      expect(response.status).toBe(200);
    }
  });

  it('is closed to a senior technician and to a technician', async () => {
    // No technician role holds a commercial row anywhere in the matrix, and
    // CRM is not the first.
    for (const actor of [seniorTechnician, technician]) {
      const response = await api.get('/leads', { as: actor.authUserId });
      expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
    }
  });

  it('is closed to a customer, who has no lead row at all', async () => {
    const response = await api.get('/leads', { as: accountOwner.authUserId });

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });

  it('is closed to an unauthenticated caller', async () => {
    const response = await api.get('/leads', { as: null });

    expect(errorCode(response)).toBe('UNAUTHENTICATED');
  });

  it('keeps a specific lead as unreachable as the list', async () => {
    const leadId = await createLead(pool, ownerAdmin.employeeId);

    for (const actor of [technician, accountOwner]) {
      const response = await api.get(`/leads/${leadId}`, { as: actor.authUserId });
      expect(response.status).toBe(403);
    }
  });

  it('lets only management delete one', async () => {
    const leadId = await createLead(pool, ownerAdmin.employeeId);

    // The office may create, edit and assign; destroying the record of a
    // relationship mirrors sites (D), which is management alone.
    expect(errorCode(await api.delete(`/leads/${leadId}`, { as: officeStaff.authUserId }))).toBe(
      'ROLE_NOT_PERMITTED',
    );
    expect((await api.delete(`/leads/${leadId}`, { as: ownerAdmin.authUserId })).status).toBe(200);
  });
});

describe('the pipeline', () => {
  const move = async (leadId: string, stage: string, body: Record<string, unknown> = {}) =>
    api.post(`/leads/${leadId}/stage`, { stage, ...body }, { as: officeStaff.authUserId });

  it('moves forward, one stage or several', async () => {
    const lead = await openLead(officeStaff.authUserId);

    expect(expectData<LeadShape>(await move(lead.id, 'contacted')).stage).toBe('contacted');
    // Skipping forward is still forward: a referral can arrive with a meeting
    // already booked, and clicking through four stages would write a history
    // that did not happen.
    expect(expectData<LeadShape>(await move(lead.id, 'quote_sent')).stage).toBe('quote_sent');
  });

  it('refuses to go backwards', async () => {
    const lead = await openLead(officeStaff.authUserId);
    await move(lead.id, 'negotiation');

    expect(errorCode(await move(lead.id, 'contacted'))).toBe('INVALID_STATUS_TRANSITION');
  });

  it('refuses to mark a lead lost without a reason', async () => {
    const lead = await openLead(officeStaff.authUserId);

    const response = await move(lead.id, 'lost');

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
    expect((response.body as { error: { field: string } }).error.field).toBe('lost_reason');
  });

  it('records the reason when it is given', async () => {
    const lead = await openLead(officeStaff.authUserId);

    const lost = expectData<LeadShape>(
      await move(lead.id, 'lost', { lost_reason: 'בחרו בספק אחר' }),
    );

    expect(lost.stage).toBe('lost');
    expect(lost.lost_reason).toBe('בחרו בספק אחר');
  });

  it('treats both outcomes as terminal', async () => {
    const won = await openLead(officeStaff.authUserId);
    await move(won.id, 'won');
    expect(errorCode(await move(won.id, 'negotiation'))).toBe('INVALID_STATUS_TRANSITION');
    expect(errorCode(await move(won.id, 'lost', { lost_reason: 'נמלכו' }))).toBe(
      'INVALID_STATUS_TRANSITION',
    );
  });

  it('conflicts on a stale version rather than overwriting', async () => {
    const lead = await openLead(officeStaff.authUserId);
    await move(lead.id, 'contacted');

    const response = await api.post(
      `/leads/${lead.id}/stage`,
      { stage: 'negotiation', expected_version: lead.version },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('VERSION_CONFLICT');
  });

  it('records won and lost as their own timeline entries', async () => {
    const lead = await openLead(officeStaff.authUserId);
    await move(lead.id, 'contacted', { note: 'שיחה ראשונה' });
    await move(lead.id, 'won');

    const detail = expectData<LeadDetailShape>(
      await api.get(`/leads/${lead.id}`, { as: officeStaff.authUserId }),
    );
    const types = detail.activities.map((entry) => entry.activity_type);
    expect(types).toContain('stage_changed');
    expect(types).toContain('won');
  });

  it('refuses a technician who tries to move one', async () => {
    const leadId = await createLead(pool, ownerAdmin.employeeId);

    const response = await api.post(
      `/leads/${leadId}/stage`,
      { stage: 'contacted' },
      { as: technician.authUserId },
    );

    expect(errorCode(response)).toBe('ROLE_NOT_PERMITTED');
  });
});

describe('assignment', () => {
  it('is manual, and unassigning is an act of its own', async () => {
    const lead = await openLead(officeStaff.authUserId);

    const assigned = expectData<LeadShape>(
      await api.post(
        `/leads/${lead.id}/assign`,
        { assigned_employee_id: officeStaff.employeeId },
        { as: officeStaff.authUserId },
      ),
    );
    expect(assigned.assigned_employee_id).toBe(officeStaff.employeeId);

    const released = expectData<LeadShape>(
      await api.post(
        `/leads/${lead.id}/assign`,
        { assigned_employee_id: null, note: 'עזב את החברה' },
        { as: officeStaff.authUserId },
      ),
    );
    expect(released.assigned_employee_id).toBeNull();

    const detail = expectData<LeadDetailShape>(
      await api.get(`/leads/${lead.id}`, { as: officeStaff.authUserId }),
    );
    expect(
      detail.activities.filter((entry) => entry.activity_type === 'assignment_changed'),
    ).toHaveLength(2);
  });

  it('never happens on its own', async () => {
    // Nothing in this system assigns a lead automatically, so a lead created
    // with no owner still has none after a stage move.
    const lead = await openLead(officeStaff.authUserId);
    await api.post(
      `/leads/${lead.id}/stage`,
      { stage: 'contacted' },
      { as: officeStaff.authUserId },
    );

    const detail = expectData<LeadDetailShape>(
      await api.get(`/leads/${lead.id}`, { as: officeStaff.authUserId }),
    );
    expect(detail.assigned_employee_id).toBeNull();
  });
});

describe('follow-ups', () => {
  const NOW = new Date('2026-09-15T11:00:00.000Z');

  it('buckets by business date, not by the clock', async () => {
    const lead = await openLead(officeStaff.authUserId);

    // Nine in the morning, local, on the day the request is made. Still
    // today's work at two in the afternoon rather than overdue.
    const scheduled = expectData<LeadShape>(
      await api.post(
        `/leads/${lead.id}/follow-up`,
        { at: '2026-09-15T06:00:00.000Z' },
        { as: officeStaff.authUserId, now: NOW },
      ),
    );

    expect(scheduled.follow_up_bucket).toBe('today');
  });

  it('calls yesterday overdue', async () => {
    const lead = await openLead(officeStaff.authUserId);
    await api.post(
      `/leads/${lead.id}/follow-up`,
      { at: '2026-09-14T06:00:00.000Z' },
      { as: officeStaff.authUserId, now: NOW },
    );

    const list = expectData<{ items: LeadShape[] }>(
      await api.get('/leads?follow_up=overdue', { as: officeStaff.authUserId, now: NOW }),
    );

    expect(list.items.map((item) => item.id)).toEqual([lead.id]);
    expect(list.items[0]!.follow_up_bucket).toBe('overdue');
  });

  it('agrees between the filter and the label', async () => {
    const lead = await openLead(officeStaff.authUserId);
    await api.post(
      `/leads/${lead.id}/follow-up`,
      { at: '2026-09-15T06:00:00.000Z' },
      { as: officeStaff.authUserId, now: NOW },
    );

    const today = expectData<{ items: LeadShape[] }>(
      await api.get('/leads?follow_up=today', { as: officeStaff.authUserId, now: NOW }),
    );
    const overdue = expectData<{ items: LeadShape[] }>(
      await api.get('/leads?follow_up=overdue', { as: officeStaff.authUserId, now: NOW }),
    );

    expect(today.items.map((item) => item.id)).toEqual([lead.id]);
    expect(overdue.items).toEqual([]);
  });

  it('completes by clearing the date, and says so in the timeline', async () => {
    const lead = await openLead(officeStaff.authUserId);
    await api.post(
      `/leads/${lead.id}/follow-up`,
      { at: '2026-09-16T06:00:00.000Z' },
      { as: officeStaff.authUserId, now: NOW },
    );

    const done = expectData<LeadShape>(
      await api.post(
        `/leads/${lead.id}/follow-up`,
        { at: null, note: 'דיברנו' },
        { as: officeStaff.authUserId, now: NOW },
      ),
    );

    expect(done.next_follow_up_at).toBeNull();
    expect(done.follow_up_bucket).toBe('none');

    const detail = expectData<LeadDetailShape>(
      await api.get(`/leads/${lead.id}`, { as: officeStaff.authUserId }),
    );
    expect(detail.activities.map((entry) => entry.activity_type)).toContain('follow_up_completed');
  });

  it('leaves a closed lead out of the attention lists', async () => {
    const lead = await openLead(officeStaff.authUserId);
    await api.post(
      `/leads/${lead.id}/follow-up`,
      { at: '2026-09-14T06:00:00.000Z' },
      { as: officeStaff.authUserId, now: NOW },
    );
    await api.post(
      `/leads/${lead.id}/stage`,
      { stage: 'lost', lost_reason: 'לא ענו' },
      { as: officeStaff.authUserId, now: NOW },
    );

    const overdue = expectData<{ items: LeadShape[] }>(
      await api.get('/leads?follow_up=overdue', { as: officeStaff.authUserId, now: NOW }),
    );

    expect(overdue.items).toEqual([]);

    // And the record says so itself, not only the filter: a closed lead is
    // owed nothing, whatever date is still on it. The date is kept — "we were
    // going to ring them Thursday and on Tuesday they said no" is history
    // worth having — but it is no longer a claim on anybody's morning.
    const detail = expectData<LeadShape>(
      await api.get(`/leads/${lead.id}`, { as: officeStaff.authUserId, now: NOW }),
    );
    expect(detail.follow_up_bucket).toBe('none');
    expect(detail.next_follow_up_at).not.toBeNull();
  });
});

describe('notes and the timeline', () => {
  it('appends a note without touching the record', async () => {
    const lead = await openLead(officeStaff.authUserId);

    const response = await api.post(
      `/leads/${lead.id}/notes`,
      { body: 'התקשרו, ביקשו הצעה לשני סניפים' },
      { as: officeStaff.authUserId },
    );
    expect(response.status).toBe(201);

    const detail = expectData<LeadDetailShape>(
      await api.get(`/leads/${lead.id}`, { as: officeStaff.authUserId }),
    );
    const note = detail.activities.find((entry) => entry.activity_type === 'note_added');
    expect(note?.body).toBe('התקשרו, ביקשו הצעה לשני סניפים');
    expect(note?.actor_name).not.toBeNull();
  });

  it('keeps a note out of the audit log', async () => {
    // Doc 2 §9 lists what the audit log must cover, and free text somebody
    // typed about a telephone call is not among them. Copying it there would
    // put customer-supplied text into the one table nobody may delete from.
    const lead = await openLead(officeStaff.authUserId);
    await api.post(
      `/leads/${lead.id}/notes`,
      { body: 'סוד מסחרי' },
      { as: officeStaff.authUserId },
    );

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.audit_log where new_value::text like '%סוד מסחרי%'`,
    );
    expect(rows[0]!.count).toBe('0');
  });

  it('records only the fields an edit actually changed', async () => {
    const lead = await openLead(officeStaff.authUserId, { phone: '02-1234567' });

    await api.patch(
      `/leads/${lead.id}`,
      {
        business_name: lead.business_name,
        phone: '052-7654321',
        source: lead.source,
      },
      { as: officeStaff.authUserId },
    );

    const { rows } = await pool.query<{ new_value: Record<string, unknown> }>(
      `select new_value from public.audit_log where action = 'lead.updated'`,
    );
    // The name did not change, so it is not in the entry. A history that
    // records the whole record on every edit answers nothing.
    expect(Object.keys(rows[0]!.new_value)).toEqual(['phone']);
  });

  it('cannot be rewritten, because the timeline is append-only', async () => {
    const lead = await openLead(officeStaff.authUserId);

    await expect(
      pool.query(`update public.lead_activities set body = 'שונה' where lead_id = $1`, [lead.id]),
    ).rejects.toThrow();
  });
});

describe('editing the details', () => {
  it('replaces the editable fields and clears what was left out', async () => {
    const lead = await openLead(officeStaff.authUserId, { contact_name: 'רונית' });

    const updated = expectData<LeadShape>(
      await api.patch(
        `/leads/${lead.id}`,
        { business_name: 'מאפיית הבוקר בעמ', source: 'referral' },
        { as: officeStaff.authUserId },
      ),
    );

    expect(updated.business_name).toBe('מאפיית הבוקר בעמ');
    expect(updated.source).toBe('referral');
    // An edit form submits every box, including the ones somebody emptied.
    expect(updated.contact_name).toBeNull();
  });

  it('conflicts rather than overwriting a change somebody else made', async () => {
    const lead = await openLead(officeStaff.authUserId);
    await api.patch(
      `/leads/${lead.id}`,
      { business_name: 'שינוי ראשון', source: 'phone' },
      { as: officeStaff.authUserId },
    );

    const response = await api.patch(
      `/leads/${lead.id}`,
      { business_name: 'שינוי שני', source: 'phone', expected_version: lead.version },
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('VERSION_CONFLICT');
  });
});

describe('search and filters', () => {
  it('finds a lead by name, contact or telephone', async () => {
    await createLead(pool, ownerAdmin.employeeId, {
      businessName: 'מעדניית שמעון',
      contactName: 'שמעון לוי',
      phone: '050-1112222',
    });
    await createLead(pool, ownerAdmin.employeeId, { businessName: 'מוסך הצפון' });

    for (const term of ['מעדניית', 'שמעון לוי', '1112222']) {
      const list = expectData<{ items: LeadShape[] }>(
        await api.get(`/leads?q=${encodeURIComponent(term)}`, { as: officeStaff.authUserId }),
      );
      expect(list.items.map((item) => item.business_name)).toEqual(['מעדניית שמעון']);
    }
  });

  it('filters to the unassigned pool', async () => {
    const mine = await createLead(pool, ownerAdmin.employeeId, {
      assignedEmployeeId: officeStaff.employeeId,
    });
    const nobodys = await createLead(pool, ownerAdmin.employeeId);

    const list = expectData<{ items: LeadShape[] }>(
      await api.get('/leads?unassigned=1', { as: officeStaff.authUserId }),
    );

    expect(list.items.map((item) => item.id)).toEqual([nobodys]);
    expect(list.items.map((item) => item.id)).not.toContain(mine);
  });

  it('filters to the open pipeline', async () => {
    await createLead(pool, ownerAdmin.employeeId, { stage: 'won' });
    const open = await createLead(pool, ownerAdmin.employeeId, { stage: 'negotiation' });

    const list = expectData<{ items: LeadShape[] }>(
      await api.get('/leads?open_only=1', { as: officeStaff.authUserId }),
    );

    expect(list.items.map((item) => item.id)).toEqual([open]);
  });

  it('appears in the global search for the roles that hold the CRM row', async () => {
    await createLead(pool, ownerAdmin.employeeId, { businessName: 'מוסך הצפון' });

    const found = expectData<{ leads: { business_name: string }[] }>(
      await api.get('/search?q=הצפון', { as: officeStaff.authUserId }),
    );
    expect(found.leads.map((lead) => lead.business_name)).toEqual(['מוסך הצפון']);

    // A senior technician may search and may not read leads, so the group is
    // present and empty rather than absent or populated.
    const senior = expectData<{ leads: unknown[] }>(
      await api.get('/search?q=הצפון', { as: seniorTechnician.authUserId }),
    );
    expect(senior.leads).toEqual([]);
  });
});

describe('a lead that has closed is owed nothing', () => {
  const NOW = new Date('2026-09-15T11:00:00.000Z');

  const withOverdueFollowUp = async (): Promise<string> => {
    const lead = await openLead(officeStaff.authUserId);
    await api.post(
      `/leads/${lead.id}/follow-up`,
      { at: '2026-09-01T06:00:00.000Z' },
      { as: officeStaff.authUserId, now: NOW },
    );
    return lead.id;
  };

  it('reports no bucket once it is lost, whatever date is still on it', async () => {
    /*
     * The regression. The bucket was computed from the date alone, so a lead
     * marked lost on Tuesday kept reporting the follow-up nobody was going to
     * make — a red "overdue" badge on the list and the detail page, while the
     * dashboard's overdue count and the overdue tab both excluded it. Two
     * different answers about the same lead.
     */
    const leadId = await withOverdueFollowUp();
    await api.post(
      `/leads/${leadId}/stage`,
      { stage: 'lost', lost_reason: 'בחרו בספק אחר' },
      { as: officeStaff.authUserId, now: NOW },
    );

    const lead = expectData<LeadShape>(
      await api.get(`/leads/${leadId}`, { as: officeStaff.authUserId, now: NOW }),
    );

    expect(lead.follow_up_bucket).toBe('none');
    // The date itself is kept. "We were going to ring them on Monday and on
    // Tuesday they said no" is worth keeping; it just stops being work.
    expect(lead.next_follow_up_at).not.toBeNull();
  });

  it('reports no bucket once it is won', async () => {
    const leadId = await withOverdueFollowUp();
    await api.post(
      `/leads/${leadId}/stage`,
      { stage: 'won' },
      { as: officeStaff.authUserId, now: NOW },
    );

    const lead = expectData<LeadShape>(
      await api.get(`/leads/${leadId}`, { as: officeStaff.authUserId, now: NOW }),
    );

    expect(lead.follow_up_bucket).toBe('none');
  });

  it('agrees with the list filter that already excluded it', async () => {
    const leadId = await withOverdueFollowUp();
    const open = await openLead(officeStaff.authUserId, { business_name: 'עדיין פתוח' });
    await api.post(
      `/leads/${open.id}/follow-up`,
      { at: '2026-09-01T06:00:00.000Z' },
      { as: officeStaff.authUserId, now: NOW },
    );
    await api.post(
      `/leads/${leadId}/stage`,
      { stage: 'lost', lost_reason: 'לא ענו' },
      { as: officeStaff.authUserId, now: NOW },
    );

    const everything = expectData<{ items: LeadShape[] }>(
      await api.get('/leads', { as: officeStaff.authUserId, now: NOW }),
    );
    const overdue = expectData<{ items: LeadShape[] }>(
      await api.get('/leads?follow_up=overdue', { as: officeStaff.authUserId, now: NOW }),
    );

    // Whatever list it appears in, the badge and the filter say the same thing.
    const overdueInFullList = everything.items.filter(
      (item) => item.follow_up_bucket === 'overdue',
    );
    expect(overdueInFullList.map((item) => item.id)).toEqual(overdue.items.map((item) => item.id));
    expect(overdue.items.map((item) => item.id)).toEqual([open.id]);
  });
});

/**
 * "תיעוד שיחה" (owner instruction 8, 2026-09-24): the business rings from
 * private phones with no switchboard, so a call is recorded by hand — how it
 * went, a line of note, and the server's time.
 */
describe('logging a call', () => {
  interface CallEntry {
    activity_type: string;
    body: string | null;
    new_value: { outcome?: string } | null;
    occurred_at: string;
    actor_name: string | null;
  }

  it('records the outcome, the note and the time, on the timeline', async () => {
    const lead = await openLead(officeStaff.authUserId);

    for (const [outcome, note] of [
      ['no_answer', null],
      ['call_back', 'ביקש שנחזור מחר בבוקר'],
      ['answered', 'מעוניינים בשירות שבועי'],
    ] as const) {
      const response = await api.post(
        `/leads/${lead.id}/calls`,
        { outcome, note },
        { as: officeStaff.authUserId },
      );
      expect(response.status).toBe(201);
    }

    const detail = expectData<{ activities: CallEntry[] }>(
      await api.get(`/leads/${lead.id}`, { as: officeStaff.authUserId }),
    );
    const calls = detail.activities.filter((entry) => entry.activity_type === 'call_logged');
    expect(calls.map((entry) => entry.new_value?.outcome).sort()).toEqual([
      'answered',
      'call_back',
      'no_answer',
    ]);
    expect(calls.find((entry) => entry.new_value?.outcome === 'call_back')?.body).toBe(
      'ביקש שנחזור מחר בבוקר',
    );
    for (const entry of calls) {
      expect(entry.actor_name).not.toBeNull();
      expect(Number.isNaN(Date.parse(entry.occurred_at))).toBe(false);
    }
  });

  it('accepts only the three outcomes', async () => {
    const lead = await openLead(officeStaff.authUserId);

    const response = await api.post(
      `/leads/${lead.id}/calls`,
      { outcome: 'voicemail' },
      { as: officeStaff.authUserId },
    );
    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('belongs to the people who work leads, and to nobody in the field', async () => {
    const lead = await openLead(officeStaff.authUserId);

    for (const actor of [technician, seniorTechnician, accountOwner]) {
      const response = await api.post(
        `/leads/${lead.id}/calls`,
        { outcome: 'answered' },
        { as: actor.authUserId },
      );
      expect(response.status).toBe(403);
    }
  });
});
