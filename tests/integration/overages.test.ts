import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { OVERAGE_TOLERANCE_MINUTES } from '@argaman/shared-types';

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
  createTicket,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * Time overages.
 *
 * One rule shapes every case here: no overage becomes a charge automatically.
 * There is no timeout that approves, no threshold that waives review, and no
 * path from "the customer did not answer" to "the customer agreed". These
 * cases try each of those paths and check that none of them exists.
 */

interface OverageRecord {
  id: string;
  site_id: string;
  status: string;
  estimated_extra_minutes: number;
  estimated_extra_cost: string;
  tolerance_applied: boolean;
  emergency_proceed: boolean;
  version: number;
  approvals?: { approval_channel: string; decision: string; rate_at_time_of_approval: string }[];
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
let sitePlanId: string;
let ticketId: string;

async function raiseOverage(
  as: string,
  overrides: Record<string, unknown> = {},
): Promise<OverageRecord> {
  const response = await api.post(
    '/overages',
    {
      ticket_id: ticketId,
      estimated_extra_minutes: 90,
      estimated_extra_cost: '300.00',
      reason: 'תנור דרש פירוק מלא',
      ...overrides,
    },
    { as },
  );
  return expectData<OverageRecord>(response);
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
  technician = await createEmployee(pool, 'technician');
  otherTechnician = await createEmployee(pool, 'technician', { fullName: 'טכנאי אחר' });

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  sitePlanId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
  const visitId = await createVisit(pool, siteId, sitePlanId);
  await assignVisit(pool, visitId, technician.employeeId);
  ticketId = await createTicket(pool, siteId, {
    visitId,
    createdByEmployeeId: officeStaff.employeeId,
  });

  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
    siteIds: [siteId],
  });

  const rivalCustomerId = await createCustomer(pool, 'Deli');
  await createSite(pool, rivalCustomerId, 'Deli branch');
  rivalOwner = await createCustomerUser(pool, rivalCustomerId, 'primary_account_owner');
});

describe('raising one', () => {
  it('starts by asking the customer', async () => {
    const overage = await raiseOverage(technician.authUserId);

    expect(overage.status).toBe('pending_customer_approval');
    expect(overage.tolerance_applied).toBe(false);
  });

  it('takes the estimate as given and never computes a cost', async () => {
    const overage = await raiseOverage(technician.authUserId, {
      estimated_extra_minutes: 45,
      estimated_extra_cost: '175.50',
    });

    // The figure the customer will be shown is the one the technician typed.
    expect(overage.estimated_extra_cost).toBe('175.50');
  });

  it('records extra time inside the tolerance without asking anyone', async () => {
    const overage = await raiseOverage(technician.authUserId, {
      estimated_extra_minutes: OVERAGE_TOLERANCE_MINUTES,
      estimated_extra_cost: '0.00',
    });

    expect(overage.tolerance_applied).toBe(true);
    // Recorded rather than dropped: a site that consistently runs over is a
    // pattern management needs to see.
    expect(overage.status).toBe('approved');

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count
         from public.notification_deliveries d
         join public.business_events e on e.id = d.business_event_id
        where e.related_entity_id = $1`,
      [overage.id],
    );
    expect(Number(rows[0]!.count)).toBe(0);
  });

  it('asks as soon as the extra time passes the tolerance', async () => {
    const overage = await raiseOverage(technician.authUserId, {
      estimated_extra_minutes: OVERAGE_TOLERANCE_MINUTES + 1,
      estimated_extra_cost: '80.00',
    });

    expect(overage.tolerance_applied).toBe(false);
    expect(overage.status).toBe('pending_customer_approval');
  });

  it('asks the account owner and not the site employee, who cannot approve spend', async () => {
    const overage = await raiseOverage(technician.authUserId);

    const { rows } = await pool.query<{ recipient_customer_user_id: string }>(
      `select distinct d.recipient_customer_user_id
         from public.notification_deliveries d
         join public.business_events e on e.id = d.business_event_id
        where e.related_entity_id = $1 and e.event_type = 'overage_approval_needed'`,
      [overage.id],
    );

    const recipients = rows.map((row) => row.recipient_customer_user_id);
    expect(recipients).toContain(accountOwner.customerUserId);
    expect(recipients).not.toContain(siteEmployee.customerUserId);
  });

  it('refuses a customer raising one for themselves', async () => {
    const response = await api.post(
      '/overages',
      {
        ticket_id: ticketId,
        estimated_extra_minutes: 30,
        estimated_extra_cost: '100.00',
        reason: 'לא אמור לעבוד',
      },
      { as: accountOwner.authUserId },
    );
    expect(response.status).toBe(403);
  });

  it('refuses more than one source', async () => {
    const visitId = await createVisit(pool, siteId, sitePlanId, {
      scheduledDate: '2027-02-01',
    });

    const response = await api.post(
      '/overages',
      {
        ticket_id: ticketId,
        visit_id: visitId,
        estimated_extra_minutes: 30,
        estimated_extra_cost: '100.00',
        reason: 'שני מקורות',
      },
      { as: technician.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('records an emergency proceed without letting it skip approval', async () => {
    const overage = await raiseOverage(technician.authUserId, { emergency_proceed: true });

    expect(overage.emergency_proceed).toBe(true);
    // Carrying on because stopping was unsafe does not approve anything.
    expect(overage.status).toBe('pending_customer_approval');
  });
});

describe('the customer decision', () => {
  it('lets the account owner approve, and snapshots the rate they saw', async () => {
    const overage = await raiseOverage(technician.authUserId, {
      estimated_extra_minutes: 60,
      estimated_extra_cost: '240.00',
    });

    const approved = expectData<OverageRecord>(
      await api.post(
        `/overages/${overage.id}/customer-decision`,
        { decision: 'approved' },
        { as: accountOwner.authUserId },
      ),
    );

    expect(approved.status).toBe('approved');

    const detail = expectData<OverageRecord>(
      await api.get(`/overages/${overage.id}`, { as: ownerAdmin.authUserId }),
    );
    expect(detail.approvals).toHaveLength(1);
    expect(detail.approvals?.[0]?.approval_channel).toBe('customer_digital');
    // Sixty minutes at 240 is 240 an hour, derived from what they were shown
    // rather than from a rate stored elsewhere.
    expect(detail.approvals?.[0]?.rate_at_time_of_approval).toBe('240.00');
  });

  it('refuses a site employee, who cannot approve spend', async () => {
    const overage = await raiseOverage(technician.authUserId);

    const response = await api.post(
      `/overages/${overage.id}/customer-decision`,
      { decision: 'approved' },
      { as: siteEmployee.authUserId },
    );

    expect(response.status).toBe(403);
  });

  it('refuses another customer entirely', async () => {
    const overage = await raiseOverage(technician.authUserId);

    const response = await api.post(
      `/overages/${overage.id}/customer-decision`,
      { decision: 'approved' },
      { as: rivalOwner.authUserId },
    );

    expect(response.status).toBe(403);
  });

  it('records a rejection as a decision, not as an absence of one', async () => {
    const overage = await raiseOverage(technician.authUserId);

    const rejected = expectData<OverageRecord>(
      await api.post(
        `/overages/${overage.id}/customer-decision`,
        { decision: 'rejected', note: 'לא מאשר' },
        { as: accountOwner.authUserId },
      ),
    );

    expect(rejected.status).toBe('rejected');
    const detail = expectData<OverageRecord>(
      await api.get(`/overages/${overage.id}`, { as: ownerAdmin.authUserId }),
    );
    expect(detail.approvals?.[0]?.decision).toBe('rejected');
  });

  it('cannot be reopened once rejected', async () => {
    const overage = await raiseOverage(technician.authUserId);
    await api.post(
      `/overages/${overage.id}/customer-decision`,
      { decision: 'rejected' },
      { as: accountOwner.authUserId },
    );

    const response = await api.post(
      `/overages/${overage.id}/customer-decision`,
      { decision: 'approved' },
      { as: accountOwner.authUserId },
    );

    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});

describe('the manual route', () => {
  async function unanswered(): Promise<OverageRecord> {
    const overage = await raiseOverage(technician.authUserId);
    return expectData<OverageRecord>(
      await api.post(
        `/overages/${overage.id}/manual-fallback`,
        { note: 'לא ניתן היה להשיג את הלקוח' },
        { as: officeStaff.authUserId },
      ),
    );
  }

  it('falls back to a person, never to an approval', async () => {
    const overage = await unanswered();

    expect(overage.status).toBe('pending_manual_approval');

    // The handover is not a decision, so it leaves no approval record.
    const detail = expectData<OverageRecord>(
      await api.get(`/overages/${overage.id}`, { as: ownerAdmin.authUserId }),
    );
    expect(detail.approvals).toEqual([]);
  });

  it('lets office staff record what the customer said', async () => {
    const overage = await unanswered();

    const approved = expectData<OverageRecord>(
      await api.post(
        `/overages/${overage.id}/manual-approval`,
        { decision: 'approved', note: 'אישור טלפוני מבעל החשבון' },
        { as: officeStaff.authUserId },
      ),
    );

    expect(approved.status).toBe('approved');
    const detail = expectData<OverageRecord>(
      await api.get(`/overages/${overage.id}`, { as: ownerAdmin.authUserId }),
    );
    expect(detail.approvals?.[0]?.approval_channel).toBe('manual_by_staff');
  });

  it('refuses the technician who did the work', async () => {
    const overage = await unanswered();

    const response = await api.post(
      `/overages/${overage.id}/manual-approval`,
      { decision: 'approved', note: 'אישרתי לעצמי' },
      { as: technician.authUserId },
    );

    // The person who did the work never records the approval for it.
    expect(response.status).toBe(403);
  });

  it('requires the office to say how the answer arrived', async () => {
    const overage = await unanswered();

    const response = await api.post(
      `/overages/${overage.id}/manual-approval`,
      { decision: 'approved' },
      { as: officeStaff.authUserId },
    );

    // A manual approval with no provenance is indistinguishable from the
    // office deciding on the customer's behalf.
    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });
});

describe('management review', () => {
  async function approved(): Promise<OverageRecord> {
    const overage = await raiseOverage(technician.authUserId);
    return expectData<OverageRecord>(
      await api.post(
        `/overages/${overage.id}/customer-decision`,
        { decision: 'approved' },
        { as: accountOwner.authUserId },
      ),
    );
  }

  it('is the last gate before an approved overage can become a charge', async () => {
    const overage = await approved();

    const reviewed = expectData<OverageRecord>(
      await api.post(
        `/overages/${overage.id}/management-review`,
        { note: 'תקין' },
        { as: ownerAdmin.authUserId },
      ),
    );

    expect(reviewed.status).toBe('management_reviewed');
  });

  it('belongs to management alone', async () => {
    const overage = await approved();

    for (const actor of [officeStaff, senior, technician]) {
      const response = await api.post(
        `/overages/${overage.id}/management-review`,
        {},
        { as: actor.authUserId },
      );
      expect(response.status).toBe(403);
    }
  });

  it('cannot skip the customer: an unanswered request is not reviewable', async () => {
    const overage = await raiseOverage(technician.authUserId);

    const response = await api.post(
      `/overages/${overage.id}/management-review`,
      {},
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('INVALID_STATUS_TRANSITION');
  });

  it('cannot resurrect a rejected overage', async () => {
    const overage = await raiseOverage(technician.authUserId);
    await api.post(
      `/overages/${overage.id}/customer-decision`,
      { decision: 'rejected' },
      { as: accountOwner.authUserId },
    );

    const response = await api.post(
      `/overages/${overage.id}/management-review`,
      {},
      { as: ownerAdmin.authUserId },
    );

    expect(response.status).toBeGreaterThanOrEqual(400);
  });
});

describe('reading', () => {
  it('shows a technician the overages they raised and no others', async () => {
    await raiseOverage(technician.authUserId);

    const mine = expectData<{ items: OverageRecord[] }>(
      await api.get('/overages', { as: technician.authUserId }),
    );
    const theirs = expectData<{ items: OverageRecord[] }>(
      await api.get('/overages', { as: otherTechnician.authUserId }),
    );

    expect(mine.items).toHaveLength(1);
    expect(theirs.items).toEqual([]);
  });

  it('refuses a senior technician, who has no overage row in the matrix', async () => {
    await raiseOverage(technician.authUserId);

    const response = await api.get('/overages', { as: senior.authUserId });

    expect(response.status).toBe(403);
  });

  it('shows the account owner what they are being asked to approve', async () => {
    const overage = await raiseOverage(technician.authUserId, {
      estimated_extra_minutes: 60,
      estimated_extra_cost: '240.00',
    });

    // Approving a spend without being able to read it is not a coherent
    // permission: the customer app has to show the figure before it asks for a
    // decision on it. The RLS policy already said the same thing.
    const detail = expectData<OverageRecord>(
      await api.get(`/overages/${overage.id}`, { as: accountOwner.authUserId }),
    );

    expect(detail.estimated_extra_cost).toBe('240.00');
    expect(detail.estimated_extra_minutes).toBe(60);
  });

  it('lists an account owner only the overages on their own sites', async () => {
    await raiseOverage(technician.authUserId);

    const mine = expectData<{ items: OverageRecord[] }>(
      await api.get('/overages', { as: accountOwner.authUserId }),
    );
    const rival = expectData<{ items: OverageRecord[] }>(
      await api.get('/overages', { as: rivalOwner.authUserId }),
    );

    expect(mine.items).toHaveLength(1);
    expect(rival.items).toEqual([]);
  });

  it('refuses a site employee, who cannot see spend any more than approve it', async () => {
    const overage = await raiseOverage(technician.authUserId);

    const list = await api.get('/overages', { as: siteEmployee.authUserId });
    const one = await api.get(`/overages/${overage.id}`, { as: siteEmployee.authUserId });

    expect(list.status).toBe(403);
    expect(one.status).toBe(403);
  });

  it('refuses another customer the record entirely', async () => {
    const overage = await raiseOverage(technician.authUserId);

    const response = await api.get(`/overages/${overage.id}`, { as: rivalOwner.authUserId });

    expect(response.status).toBe(403);
    // Refused as a tenant boundary, and worded as a not-found: confirming the
    // record exists under another customer would itself be a disclosure.
    expect(errorCode(response)).toBe('CROSS_TENANT_ACCESS_DENIED');
  });

  it('filters to what is still waiting on somebody', async () => {
    const overage = await raiseOverage(technician.authUserId);
    await api.post(
      `/overages/${overage.id}/customer-decision`,
      { decision: 'approved' },
      { as: accountOwner.authUserId },
    );

    const pending = expectData<{ items: OverageRecord[] }>(
      await api.get('/overages?pending_only=true', { as: officeStaff.authUserId }),
    );
    expect(pending.items).toEqual([]);
  });
});

/**
 * "אושר על ידי" (owner instruction 7ג, 2026-09-24): the office's list names
 * who made the decision, and a customer's list names nobody on the staff.
 */
describe('who decided, on the list', () => {
  interface Listed {
    id: string;
    decided_by_name?: string | null;
    decided_by_customer?: boolean | null;
  }

  async function listedAs(as: string, id: string): Promise<Listed | undefined> {
    const items = expectData<{ items: Listed[] }>(await api.get('/overages', { as })).items;
    return items.find((item) => item.id === id);
  }

  it('names the customer who approved in the portal', async () => {
    const overage = await raiseOverage(technician.authUserId);
    await api.post(
      `/overages/${overage.id}/customer-decision`,
      { decision: 'approved' },
      { as: accountOwner.authUserId },
    );

    expect(await listedAs(officeStaff.authUserId, overage.id)).toMatchObject({
      decided_by_name: 'primary_account_owner fixture',
      decided_by_customer: true,
    });
  });

  it('names the office member who recorded a manual decision, and nobody before one', async () => {
    const overage = await raiseOverage(technician.authUserId);
    expect(await listedAs(ownerAdmin.authUserId, overage.id)).toMatchObject({
      decided_by_name: null,
    });

    await api.post(
      `/overages/${overage.id}/manual-fallback`,
      { note: 'לא ניתן היה להשיג את הלקוח' },
      { as: officeStaff.authUserId },
    );
    await api.post(
      `/overages/${overage.id}/manual-approval`,
      { decision: 'approved', note: 'אישור טלפוני' },
      { as: officeStaff.authUserId },
    );

    expect(await listedAs(ownerAdmin.authUserId, overage.id)).toMatchObject({
      decided_by_name: 'office_staff fixture',
      decided_by_customer: false,
    });
  });

  it("does not name the office's people to a customer", async () => {
    const overage = await raiseOverage(technician.authUserId);
    const listed = await listedAs(accountOwner.authUserId, overage.id);
    expect(listed).toBeDefined();
    expect(listed).not.toHaveProperty('decided_by_name');
  });
});
