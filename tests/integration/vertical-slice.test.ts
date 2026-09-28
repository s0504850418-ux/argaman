import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createPool } from '../helpers/database.ts';
import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createPlanTemplate,
  createSite,
  createSitePlan,
  createVisit,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The first vertical slice, end to end through the real API.
 *
 * Customer opens a ticket, the office sees it, a technician is assigned, the
 * technician starts the work, uploads the required completion photo, closes
 * the ticket, and the customer sees the result.
 *
 * Doc 2 section 17 asks for exactly this before building outwards, because a
 * flow that has never run end to end is a set of components that happen to
 * compile. Every step below goes through the router, the authorization check,
 * the state machine, the transaction and the audit trail. Nothing is stubbed.
 */

let pool: Pool;
let api: TestApi;

interface World {
  ownerAdmin: { employeeId: string; authUserId: string };
  officeStaff: { employeeId: string; authUserId: string };
  technician: { employeeId: string; authUserId: string };
  otherTechnician: { employeeId: string; authUserId: string };
  customer: { customerId: string; siteId: string; sitePlanId: string };
  accountOwner: { customerUserId: string; authUserId: string };
  siteEmployee: { customerUserId: string; authUserId: string };
  visitId: string;
  /** A second, unrelated customer, for the cross-tenant assertions. */
  rival: { siteId: string; accountOwnerAuthUserId: string; visitId: string };
}

let world: World;

/** Today in the business timezone, which is what the API works in. */
function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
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

  const ownerAdmin = await createEmployee(pool, 'owner_admin', { fullName: 'Owner' });
  const officeStaff = await createEmployee(pool, 'office_staff', { fullName: 'Office' });
  const technician = await createEmployee(pool, 'technician', { fullName: 'Technician' });
  const otherTechnician = await createEmployee(pool, 'technician', { fullName: 'Other' });

  const customerId = await createCustomer(pool, 'Bakery');
  const siteId = await createSite(pool, customerId, 'Bakery branch');
  const templateId = await createPlanTemplate(pool, { name: 'Standard' });
  const sitePlanId = await createSitePlan(pool, siteId, ownerAdmin.employeeId, { templateId });

  const accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner', {
    fullName: 'Bakery owner',
  });
  const siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
    siteIds: [siteId],
    fullName: 'Bakery branch manager',
  });

  const visitId = await createVisit(pool, siteId, sitePlanId, { scheduledDate: today() });

  const rivalCustomerId = await createCustomer(pool, 'Deli');
  const rivalSiteId = await createSite(pool, rivalCustomerId, 'Deli branch');
  const rivalTemplateId = await createPlanTemplate(pool, { name: 'Rival standard' });
  const rivalPlanId = await createSitePlan(pool, rivalSiteId, ownerAdmin.employeeId, {
    templateId: rivalTemplateId,
  });
  const rivalOwner = await createCustomerUser(pool, rivalCustomerId, 'primary_account_owner', {
    fullName: 'Deli owner',
  });
  const rivalVisitId = await createVisit(pool, rivalSiteId, rivalPlanId, {
    scheduledDate: today(),
  });

  world = {
    ownerAdmin,
    officeStaff,
    technician,
    otherTechnician,
    customer: { customerId, siteId, sitePlanId },
    accountOwner,
    siteEmployee,
    visitId,
    rival: {
      siteId: rivalSiteId,
      accountOwnerAuthUserId: rivalOwner.authUserId,
      visitId: rivalVisitId,
    },
  };
});

describe('the complete flow, customer to technician and back', () => {
  it('carries one ticket from the customer opening it to the customer seeing it done', async () => {
    // 1. The customer opens a ticket. No visit is named, so it attaches to the
    //    site's next scheduled visit on its own.
    const created = await api.post(
      '/tickets',
      {
        site_id: world.customer.siteId,
        title: 'מקרר התצוגה לא מקרר',
        description: 'הטמפרטורה עולה אחרי הצהריים',
        priority: 'high',
      },
      { as: world.accountOwner.authUserId },
    );
    expect(created.status).toBe(201);
    const ticket = expectData<{ id: string; status: string; visit_id: string | null }>(created);
    expect(ticket.status).toBe('assigned_to_visit');
    expect(ticket.visit_id).toBe(world.visitId);

    // 2. The office sees it in their list.
    const officeList = await api.get('/tickets', { as: world.officeStaff.authUserId });
    const officeTickets = expectData<{ items: { id: string }[] }>(officeList);
    expect(officeTickets.items.map((item) => item.id)).toContain(ticket.id);

    // 3. The office assigns a technician to the visit.
    const assigned = await api.post(
      `/visits/${world.visitId}/assign`,
      { assignments: [{ employee_id: world.technician.employeeId, role_on_visit: 'primary' }] },
      { as: world.officeStaff.authUserId },
    );
    expect(assigned.status).toBe(200);

    // 4. The technician sees the work in their day view, with the ticket on it.
    const day = await api.get(`/technicians/${world.technician.employeeId}/day?date=${today()}`, {
      as: world.technician.authUserId,
    });
    const dayData = expectData<{
      visits: { id: string; tickets: { id: string; has_after_photo: boolean }[] }[];
    }>(day);
    expect(dayData.visits).toHaveLength(1);
    expect(dayData.visits[0]!.tickets.map((item) => item.id)).toEqual([ticket.id]);
    expect(dayData.visits[0]!.tickets[0]!.has_after_photo).toBe(false);

    // 5. The technician starts the work.
    const started = await api.patch(
      `/tickets/${ticket.id}/status`,
      { status: 'in_progress' },
      { as: world.technician.authUserId },
    );
    expect(started.status).toBe(200);
    expect(expectData<{ status: string }>(started).status).toBe('in_progress');

    // 6. Closing without a photo is refused. This is the business rule, checked
    //    by the state machine before the database ever sees the update.
    const closedTooEarly = await api.patch(
      `/tickets/${ticket.id}/status`,
      { status: 'done' },
      { as: world.technician.authUserId },
    );
    expect(closedTooEarly.status).toBe(422);
    expect(errorCode(closedTooEarly)).toBe('TICKET_PHOTO_REQUIRED');

    // 7. The technician records the completion photo.
    const attachment = await api.post(
      `/tickets/${ticket.id}/attachments`,
      {
        file_name: 'after.jpg',
        declared_mime_type: 'image/jpeg',
        file_size_bytes: 204_800,
        tag: 'after',
      },
      { as: world.technician.authUserId },
    );
    expect(attachment.status).toBe(201);
    const attachmentData = expectData<{ id: string; upload_path: string; upload_status: string }>(
      attachment,
    );
    // The storage key is generated server-side, never taken from the client.
    expect(attachmentData.upload_path).toMatch(
      new RegExp(`^tickets/${ticket.id}/[0-9a-f-]+\\.jpg$`),
    );
    expect(attachmentData.upload_status).toBe('pending');

    // 8. Now the ticket can be closed, even though the image is still queued —
    //    which is what makes closing a ticket offline possible.
    const closed = await api.patch(
      `/tickets/${ticket.id}/status`,
      { status: 'done' },
      { as: world.technician.authUserId },
    );
    expect(closed.status).toBe(200);
    expect(expectData<{ status: string }>(closed).status).toBe('done');

    // 9. The upload finishes and is confirmed.
    // Real JPEG magic bytes (0xFF 0xD8 0xFF...) — confirm reads the object
    // back and checks them, standing in for the client's PUT to the signed
    // upload URL, which this suite never performs for real.
    api.storage.objects.set(
      `ticket-attachments/${attachmentData.upload_path}`,
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]),
    );
    const confirmed = await api.post(
      `/tickets/${ticket.id}/attachments/${attachmentData.id}/confirm`,
      {},
      { as: world.technician.authUserId },
    );
    expect(expectData<{ upload_status: string }>(confirmed).upload_status).toBe('uploaded');

    // 10. The customer sees the completed result.
    const customerView = await api.get(`/tickets/${ticket.id}`, {
      as: world.accountOwner.authUserId,
    });
    expect(expectData<{ status: string }>(customerView).status).toBe('done');

    // The trail the flow left behind: a status history entry per transition,
    // an audit entry per action, and a notification for the customer.
    const history = await pool.query<{ from_status: string | null; to_status: string }>(
      `select from_status::text as from_status, to_status::text as to_status
         from public.ticket_status_history where ticket_id = $1 order by changed_at`,
      [ticket.id],
    );
    expect(history.rows).toEqual([
      { from_status: null, to_status: 'assigned_to_visit' },
      { from_status: 'assigned_to_visit', to_status: 'in_progress' },
      { from_status: 'in_progress', to_status: 'done' },
    ]);

    const audit = await pool.query<{ action: string }>(
      `select action from public.audit_log where entity_id = $1 order by occurred_at`,
      [ticket.id],
    );
    expect(audit.rows.map((row) => row.action)).toEqual([
      'ticket.created',
      'ticket.status_changed',
      'ticket.status_changed',
    ]);

    const notifications = await pool.query<{ title: string }>(
      `select d.title
         from public.notification_deliveries d
         join public.business_events e on e.id = d.business_event_id
        where e.related_entity_id = $1 and d.recipient_customer_user_id is not null`,
      [ticket.id],
    );
    expect(notifications.rows.map((row) => row.title)).toContain('הקריאה הושלמה');
  });
});

describe('authorization along the flow', () => {
  it('refuses an unauthenticated caller', async () => {
    const response = await api.get('/tickets', { as: null });
    expect(response.status).toBe(401);
    expect(errorCode(response)).toBe('UNAUTHENTICATED');
  });

  it('refuses a technician who is not assigned to the visit', async () => {
    const created = await api.post(
      '/tickets',
      { site_id: world.customer.siteId, title: 'Work' },
      { as: world.accountOwner.authUserId },
    );
    const ticket = expectData<{ id: string }>(created);

    await api.post(
      `/visits/${world.visitId}/assign`,
      { assignments: [{ employee_id: world.technician.employeeId }] },
      { as: world.officeStaff.authUserId },
    );

    const response = await api.patch(
      `/tickets/${ticket.id}/status`,
      { status: 'in_progress' },
      { as: world.otherTechnician.authUserId },
    );
    expect(response.status).toBe(403);
  });

  it('refuses office staff a work-status change while allowing them to cancel', async () => {
    const created = await api.post(
      '/tickets',
      { site_id: world.customer.siteId, title: 'Work' },
      { as: world.accountOwner.authUserId },
    );
    const ticket = expectData<{ id: string }>(created);

    const started = await api.patch(
      `/tickets/${ticket.id}/status`,
      { status: 'in_progress' },
      { as: world.officeStaff.authUserId },
    );
    expect(started.status).toBe(403);

    const cancelled = await api.post(
      `/tickets/${ticket.id}/cancel`,
      { reason: 'הלקוח ביטל טלפונית' },
      { as: world.officeStaff.authUserId },
    );
    expect(cancelled.status).toBe(200);
    expect(expectData<{ status: string }>(cancelled).status).toBe('cancelled');
  });

  it('refuses a technician assigning themselves to a visit', async () => {
    const response = await api.post(
      `/visits/${world.visitId}/assign`,
      { assignments: [{ employee_id: world.technician.employeeId }] },
      { as: world.technician.authUserId },
    );
    expect(response.status).toBe(403);
  });

  it('shows a technician only their own day, not a colleague’s', async () => {
    const response = await api.get(
      `/technicians/${world.otherTechnician.employeeId}/day?date=${today()}`,
      { as: world.technician.authUserId },
    );
    expect(response.status).toBe(403);
  });

  it('lets the office read any technician’s day', async () => {
    const response = await api.get(
      `/technicians/${world.technician.employeeId}/day?date=${today()}`,
      { as: world.officeStaff.authUserId },
    );
    expect(response.status).toBe(200);
  });
});

describe('tenant isolation across the flow', () => {
  it('refuses a customer opening a ticket on another customer’s site', async () => {
    const response = await api.post(
      '/tickets',
      { site_id: world.rival.siteId, title: 'Not mine' },
      { as: world.accountOwner.authUserId },
    );
    expect(response.status).toBe(403);
    expect(errorCode(response)).toBe('CROSS_TENANT_ACCESS_DENIED');
  });

  it('refuses attaching a ticket to another customer’s visit', async () => {
    const response = await api.post(
      '/tickets',
      {
        site_id: world.customer.siteId,
        visit_id: world.rival.visitId,
        title: 'Wrong visit',
      },
      { as: world.accountOwner.authUserId },
    );
    expect(response.status).toBe(403);
    expect(errorCode(response)).toBe('CROSS_TENANT_ACCESS_DENIED');
  });

  it('never returns another customer’s ticket, by id or in a list', async () => {
    const rivalTicket = expectData<{ id: string }>(
      await api.post(
        '/tickets',
        { site_id: world.rival.siteId, title: 'Deli work' },
        { as: world.rival.accountOwnerAuthUserId },
      ),
    );

    const direct = await api.get(`/tickets/${rivalTicket.id}`, {
      as: world.accountOwner.authUserId,
    });
    expect(direct.status).toBe(403);
    // The refusal reads as a miss: confirming the record exists elsewhere would
    // itself leak.
    expect((direct.body as { error: { message: string } }).error.message).toBe(
      'הפריט המבוקש לא נמצא.',
    );

    const list = await api.get('/tickets', { as: world.accountOwner.authUserId });
    const items = expectData<{ items: { id: string }[] }>(list).items;
    expect(items.map((item) => item.id)).not.toContain(rivalTicket.id);
  });

  it('scopes a site employee to the sites they were given', async () => {
    const secondSite = await createSite(pool, world.customer.customerId, 'Second branch');
    await createSitePlan(pool, secondSite, world.ownerAdmin.employeeId, {});

    // The account owner reaches every site under their customer.
    const ownerCreate = await api.post(
      '/tickets',
      { site_id: secondSite, title: 'Owner can' },
      { as: world.accountOwner.authUserId },
    );
    expect(ownerCreate.status).toBe(201);

    // The site employee has no access row for the new branch.
    const employeeCreate = await api.post(
      '/tickets',
      { site_id: secondSite, title: 'Employee cannot' },
      { as: world.siteEmployee.authUserId },
    );
    expect(employeeCreate.status).toBe(403);
  });
});

describe('idempotency', () => {
  it('creates one ticket however many times the same request is replayed', async () => {
    const key = randomUUID();
    const payload = { site_id: world.customer.siteId, title: 'Double click' };

    const first = await api.post('/tickets', payload, {
      as: world.accountOwner.authUserId,
      idempotencyKey: key,
    });
    const second = await api.post('/tickets', payload, {
      as: world.accountOwner.authUserId,
      idempotencyKey: key,
    });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(expectData<{ id: string }>(second).id).toBe(expectData<{ id: string }>(first).id);

    const count = await pool.query<{ count: string }>(
      `select count(*) as count from public.tickets where site_id = $1`,
      [world.customer.siteId],
    );
    expect(Number(count.rows[0]!.count)).toBe(1);
  });

  it('refuses the same key with a different payload', async () => {
    const key = randomUUID();
    await api.post(
      '/tickets',
      { site_id: world.customer.siteId, title: 'First' },
      { as: world.accountOwner.authUserId, idempotencyKey: key },
    );

    const second = await api.post(
      '/tickets',
      { site_id: world.customer.siteId, title: 'Different' },
      { as: world.accountOwner.authUserId, idempotencyKey: key },
    );
    expect(second.status).toBe(409);
    expect(errorCode(second)).toBe('IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD');
  });

  it('lets a different actor use the same key value without colliding', async () => {
    const key = randomUUID();
    const first = await api.post(
      '/tickets',
      { site_id: world.customer.siteId, title: 'Mine' },
      { as: world.accountOwner.authUserId, idempotencyKey: key },
    );
    const second = await api.post(
      '/tickets',
      { site_id: world.rival.siteId, title: 'Theirs' },
      { as: world.rival.accountOwnerAuthUserId, idempotencyKey: key },
    );

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(expectData<{ id: string }>(first).id).not.toBe(expectData<{ id: string }>(second).id);
  });

  it('demands a key on a state-changing request', async () => {
    const response = await api.post(
      '/tickets',
      { site_id: world.customer.siteId, title: 'No key' },
      { as: world.accountOwner.authUserId, idempotencyKey: null },
    );
    expect(response.status).toBe(400);
    expect(errorCode(response)).toBe('MISSING_IDEMPOTENCY_KEY');
  });

  it('lets a failed request be retried with the same key once fixed', async () => {
    const key = randomUUID();
    const rejected = await api.post(
      '/tickets',
      { site_id: world.customer.siteId, title: '' },
      { as: world.accountOwner.authUserId, idempotencyKey: key },
    );
    expect(rejected.status).toBe(422);

    const retried = await api.post(
      '/tickets',
      { site_id: world.customer.siteId, title: 'Now with a title' },
      { as: world.accountOwner.authUserId, idempotencyKey: key },
    );
    expect(retried.status).toBe(201);
  });
});

describe('validation', () => {
  it('rejects a ticket with no title, naming the field', async () => {
    const response = await api.post(
      '/tickets',
      { site_id: world.customer.siteId, title: '   ' },
      { as: world.accountOwner.authUserId },
    );
    expect(response.status).toBe(422);
    expect((response.body as { error: { field?: string } }).error.field).toBe('title');
  });

  it('rejects an unknown site rather than creating an orphan ticket', async () => {
    const response = await api.post(
      '/tickets',
      { site_id: randomUUID(), title: 'Nowhere' },
      { as: world.accountOwner.authUserId },
    );
    expect(response.status).toBe(404);
  });

  it('rejects a malformed identifier before touching the database', async () => {
    const response = await api.post(
      '/tickets',
      { site_id: 'not-a-uuid', title: 'Bad id' },
      { as: world.accountOwner.authUserId },
    );
    expect(response.status).toBe(422);
  });
});

describe('what an error reveals', () => {
  it('never puts a stack trace or internal detail in a response', async () => {
    const response = await api.get(`/tickets/${randomUUID()}`, {
      as: world.accountOwner.authUserId,
    });
    const body = response.body as { error: Record<string, unknown> };
    // The allowed keys, not an exact set: a version conflict also carries
    // `current`, which OFFLINE_SYNC_SPEC.md section 4 requires. Everything
    // else — the cause, the SQL, the stack — stays server-side.
    for (const key of Object.keys(body.error)) {
      expect(['code', 'message', 'field', 'current']).toContain(key);
    }
    expect(body.error['cause']).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain('at ');
    expect(JSON.stringify(body)).not.toContain('select ');
  });

  it('carries a request id on every response, success or failure', async () => {
    const ok = await api.get('/tickets', { as: world.officeStaff.authUserId });
    const failed = await api.get('/tickets', { as: null });
    expect((ok.body as { meta: { request_id: string } }).meta.request_id).toMatch(
      /^[0-9a-f-]{36}$/,
    );
    expect((failed.body as { meta: { request_id: string } }).meta.request_id).toMatch(
      /^[0-9a-f-]{36}$/,
    );
  });

  it('keeps credentials out of the log', async () => {
    api.logs.length = 0;
    await api.get('/tickets', { as: null });
    const serialised = JSON.stringify(api.logs);
    expect(serialised).not.toContain('Bearer');
  });
});

describe('the visit a ticket sits on, carried with the ticket', () => {
  /**
   * The cancellation window is measured from the visit date, so a client
   * holding a ticket but not its visit cannot tell whether the customer may
   * still cancel. Making it fetch the site's visits to find one date is a
   * request that grows with the site's history, so the date travels with the
   * ticket instead.
   */
  it('is present the moment the ticket is created', async () => {
    const created = await api.post(
      '/tickets',
      { site_id: world.customer.siteId, title: 'מקרר לא מקרר' },
      { as: world.accountOwner.authUserId },
    );

    const ticket = expectData<{
      visit_id: string | null;
      visit_scheduled_date: string | null;
      visit_scheduled_start_time: string | null;
    }>(created);

    expect(ticket.visit_id).toBe(world.visitId);
    expect(ticket.visit_scheduled_date).toBe(today());
    expect(ticket.visit_scheduled_start_time).toMatch(/^09:00/);
  });

  it('is null while the ticket has no visit', async () => {
    // A site whose only visit is in the past has no next scheduled visit, so
    // a new ticket opens unattached.
    const lonelySite = await createSite(pool, world.customer.customerId, 'Bakery annex');
    await createSitePlan(pool, lonelySite, world.ownerAdmin.employeeId);

    const created = await api.post(
      '/tickets',
      { site_id: lonelySite, title: 'ללא ביקור' },
      { as: world.officeStaff.authUserId },
    );

    const ticket = expectData<{
      visit_id: string | null;
      visit_scheduled_date: string | null;
    }>(created);
    expect(ticket.visit_id).toBeNull();
    expect(ticket.visit_scheduled_date).toBeNull();
  });

  it('follows the ticket when management attaches it to a visit', async () => {
    // A site with no scheduled visit, so the new ticket opens unattached and
    // the attachment below is a real transition rather than a no-op.
    const site = await createSite(pool, world.customer.customerId, 'Bakery depot');
    const plan = await createSitePlan(pool, site, world.ownerAdmin.employeeId);

    const created = await api.post(
      '/tickets',
      { site_id: site, title: 'לשייך לביקור' },
      { as: world.officeStaff.authUserId },
    );

    // Scheduled only now, so the ticket above could not have picked it up as
    // the site's next visit.
    const later = await createVisit(pool, site, plan, { scheduledDate: '2027-01-04' });
    const ticket = expectData<{ id: string; visit_scheduled_date: string | null }>(created);
    expect(ticket.visit_scheduled_date).toBeNull();

    // Attaching a ticket to a visit is a management action: the matrix gives
    // office_staff cancel but not update_status on tickets.
    const moved = await api.patch(
      `/tickets/${ticket.id}/status`,
      { status: 'assigned_to_visit', visit_id: later },
      { as: world.ownerAdmin.authUserId },
    );

    expect(expectData<{ visit_scheduled_date: string }>(moved).visit_scheduled_date).toBe(
      '2027-01-04',
    );
  });

  it('appears on the list as well as on the single read', async () => {
    await api.post(
      '/tickets',
      { site_id: world.customer.siteId, title: 'ברשימה גם כן' },
      { as: world.accountOwner.authUserId },
    );

    const list = expectData<{ items: { visit_scheduled_date: string | null }[] }>(
      await api.get('/tickets', { as: world.accountOwner.authUserId }),
    );

    expect(list.items[0]!.visit_scheduled_date).toBe(today());
  });
});

describe('the customer cancellation window, through the API', () => {
  /**
   * STATE_MACHINES.md section 1: a customer may self-cancel a ticket until
   * 16:00 on the day before its visit, "enforced at API layer, not DB". The
   * deadline is a wall-clock time in a country that changes its UTC offset
   * twice a year, so these cases pin the instant, not the elapsed hours.
   *
   * They also stand as the regression test for a defect this suite previously
   * could not see: the driver returned `scheduled_date` as a Date, and the
   * rule reads a business date by splitting it on the dash, so the window was
   * never evaluated at all.
   */
  async function ticketOnVisitDated(date: string): Promise<string> {
    const visitId = await createVisit(pool, world.customer.siteId, world.customer.sitePlanId, {
      scheduledDate: date,
    });
    const created = await api.post(
      '/tickets',
      { site_id: world.customer.siteId, visit_id: visitId, title: 'לבדיקת חלון הביטול' },
      { as: world.accountOwner.authUserId },
    );
    return expectData<{ id: string }>(created).id;
  }

  it('lets the customer cancel before 16:00 on the day before', async () => {
    const ticketId = await ticketOnVisitDated('2027-01-04');

    const response = await api.post(
      `/tickets/${ticketId}/cancel`,
      { reason: 'כבר לא נדרש' },
      // 13:00Z is 15:00 in Israel in January — an hour inside the window.
      { as: world.accountOwner.authUserId, now: new Date('2027-01-03T13:00:00.000Z') },
    );

    expect(response.status).toBe(200);
    expect(expectData<{ status: string }>(response).status).toBe('cancelled');
  });

  it('refuses the customer once 16:00 on the day before has passed', async () => {
    const ticketId = await ticketOnVisitDated('2027-01-04');

    const response = await api.post(
      `/tickets/${ticketId}/cancel`,
      { reason: 'מאוחר מדי' },
      // 14:00Z is exactly 16:00 in Israel in January: the deadline itself.
      { as: world.accountOwner.authUserId, now: new Date('2027-01-03T14:00:00.000Z') },
    );

    expect(response.status).toBe(409);
    expect(errorCode(response)).toBe('CANCELLATION_WINDOW_CLOSED');
  });

  it('measures the deadline in wall-clock time across the summer offset', async () => {
    const ticketId = await ticketOnVisitDated('2027-07-05');

    // 13:00Z is 16:00 in Israel in July, when the offset is +03:00. The same
    // instant is inside the window in January and outside it in July, which is
    // exactly what a fixed-offset implementation would get wrong.
    const response = await api.post(
      `/tickets/${ticketId}/cancel`,
      { reason: 'קיץ' },
      { as: world.accountOwner.authUserId, now: new Date('2027-07-04T13:00:00.000Z') },
    );

    expect(errorCode(response)).toBe('CANCELLATION_WINDOW_CLOSED');
  });

  it('does not apply the window to the office, which may cancel at any time', async () => {
    const ticketId = await ticketOnVisitDated('2027-01-04');

    const response = await api.post(
      `/tickets/${ticketId}/cancel`,
      { reason: 'ביטול מהמשרד' },
      { as: world.officeStaff.authUserId, now: new Date('2027-01-03T20:00:00.000Z') },
    );

    expect(response.status).toBe(200);
  });

  it('keeps a ticket with no visit cancellable, having nothing to be late for', async () => {
    const lonelySite = await createSite(pool, world.customer.customerId, 'Bakery kiosk');
    await createSitePlan(pool, lonelySite, world.ownerAdmin.employeeId);
    const created = await api.post(
      '/tickets',
      { site_id: lonelySite, title: 'ללא ביקור' },
      { as: world.officeStaff.authUserId },
    );
    const ticketId = expectData<{ id: string }>(created).id;

    // The site employee has no access row for this site, so the account owner
    // is the customer-side caller here.
    const response = await api.post(
      `/tickets/${ticketId}/cancel`,
      { reason: 'לא רלוונטי' },
      { as: world.accountOwner.authUserId },
    );

    expect(response.status).toBe(200);
  });
});
