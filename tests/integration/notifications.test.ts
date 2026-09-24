import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  createSitePlan,
  createTicket,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The in-app inbox.
 *
 * Two endpoints from API_CONTRACTS.md §4 and one property underneath both of
 * them: the recipient is the authenticated caller and cannot be asked for. So
 * the cases that matter most here are the ones that try to read or touch
 * somebody else's inbox and find nothing there.
 */

interface NotificationItem {
  id: string;
  event_type: string;
  related_entity_type: string;
  related_entity_id: string;
  site_id: string | null;
  title: string;
  body: string;
  read_at: string | null;
  created_at: string;
}

interface Inbox {
  items: NotificationItem[];
  unread_count: number;
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

let siteId: string;

/** Writes one event with one in-app delivery, the way a business operation does. */
interface Delivery {
  employeeId?: string;
  customerUserId?: string;
  title?: string;
  body?: string;
  createdAt?: string;
}

async function deliver(recipient: Delivery): Promise<string> {
  const event = await pool.query<{ id: string }>(
    `insert into public.business_events
       (event_type, related_entity_type, related_entity_id, site_id, payload)
     values ('visit_scheduled', 'visits', gen_random_uuid(), $1, '{}'::jsonb)
     returning id`,
    [siteId],
  );

  const delivery = await pool.query<{ id: string }>(
    `insert into public.notification_deliveries
       (business_event_id, recipient_type, recipient_employee_id, recipient_customer_user_id,
        channel, title, body, created_at)
     values ($1, $2, $3, $4, 'in_app', $5, $6, coalesce($7::timestamptz, now()))
     returning id`,
    [
      event.rows[0]!.id,
      recipient.employeeId === undefined ? 'customer_user' : 'employee',
      recipient.employeeId ?? null,
      recipient.customerUserId ?? null,
      recipient.title ?? 'נקבע ביקור',
      recipient.body ?? 'ביקור תחזוקה נקבע לאתר',
      recipient.createdAt ?? null,
    ],
  );

  return delivery.rows[0]!.id;
}

async function inbox(as: string, query = ''): Promise<Inbox> {
  return expectData<Inbox>(await api.get(`/notifications${query}`, { as }));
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
  technician = await createEmployee(pool, 'technician');

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

describe('the list', () => {
  it('shows what was delivered, with the event it came from', async () => {
    await deliver({ employeeId: officeStaff.employeeId });

    const { items, unread_count } = await inbox(officeStaff.authUserId);

    expect(items).toHaveLength(1);
    expect(items[0]!.event_type).toBe('visit_scheduled');
    expect(items[0]!.site_id).toBe(siteId);
    expect(items[0]!.read_at).toBeNull();
    expect(unread_count).toBe(1);
  });

  it('is empty for somebody with nothing waiting', async () => {
    await deliver({ employeeId: officeStaff.employeeId });

    const { items, unread_count } = await inbox(technician.authUserId);

    expect(items).toEqual([]);
    expect(unread_count).toBe(0);
  });

  it('never shows one person the notification another was sent', async () => {
    await deliver({ employeeId: ownerAdmin.employeeId, title: 'להנהלה בלבד' });
    await deliver({ customerUserId: accountOwner.customerUserId, title: 'ללקוח בלבד' });

    expect((await inbox(ownerAdmin.authUserId)).items.map((item) => item.title)).toEqual([
      'להנהלה בלבד',
    ]);
    expect((await inbox(accountOwner.authUserId)).items.map((item) => item.title)).toEqual([
      'ללקוח בלבד',
    ]);
  });

  it('reaches a customer as readily as an employee', async () => {
    await deliver({ customerUserId: accountOwner.customerUserId });

    expect((await inbox(accountOwner.authUserId)).unread_count).toBe(1);
  });

  it('leaves the other channels to the delivery worker', async () => {
    const event = await pool.query<{ id: string }>(
      `insert into public.business_events
         (event_type, related_entity_type, related_entity_id, site_id, payload)
       values ('sos_created', 'sos_requests', gen_random_uuid(), $1, '{}'::jsonb)
       returning id`,
      [siteId],
    );
    for (const channel of ['whatsapp', 'push', 'sms', 'email']) {
      await pool.query(
        `insert into public.notification_deliveries
           (business_event_id, recipient_type, recipient_employee_id, channel, title, body)
         values ($1, 'employee', $2, $3::public.notification_channel, 'SOS', 'קריאת חירום')`,
        [event.rows[0]!.id, officeStaff.employeeId, channel],
      );
    }

    // A WhatsApp message is read in WhatsApp. Listing it here would invite
    // somebody to mark as read something they never saw.
    expect((await inbox(officeStaff.authUserId)).items).toEqual([]);
  });

  it('narrows to the unread ones', async () => {
    const read = await deliver({ employeeId: officeStaff.employeeId, title: 'כבר נקראה' });
    await deliver({ employeeId: officeStaff.employeeId, title: 'עוד לא נקראה' });
    await api.post(`/notifications/${read}/read`, {}, { as: officeStaff.authUserId });

    const { items, unread_count } = await inbox(officeStaff.authUserId, '?unread_only=true');

    expect(items.map((item) => item.title)).toEqual(['עוד לא נקראה']);
    expect(unread_count).toBe(1);
  });

  it('counts every unread one, not only the page', async () => {
    for (let index = 0; index < 3; index += 1) {
      await deliver({ employeeId: officeStaff.employeeId, title: `התראה ${String(index)}` });
    }

    const { items, unread_count } = await inbox(officeStaff.authUserId, '?limit=1');

    expect(items).toHaveLength(1);
    // Otherwise the badge would say one however many are waiting.
    expect(unread_count).toBe(3);
  });

  it('pages newest first', async () => {
    await deliver({
      employeeId: officeStaff.employeeId,
      title: 'ישנה',
      createdAt: '2026-01-01T08:00:00Z',
    });
    await deliver({
      employeeId: officeStaff.employeeId,
      title: 'חדשה',
      createdAt: '2026-02-01T08:00:00Z',
    });

    const first = expectData<Inbox & { items: NotificationItem[] }>(
      await api.get('/notifications?limit=1', { as: officeStaff.authUserId }),
    );
    expect(first.items.map((item) => item.title)).toEqual(['חדשה']);

    const cursor = (
      (await api.get('/notifications?limit=1', { as: officeStaff.authUserId })).body as {
        meta: { next_cursor: string };
      }
    ).meta.next_cursor;
    const second = await inbox(officeStaff.authUserId, `?limit=1&cursor=${cursor}`);

    expect(second.items.map((item) => item.title)).toEqual(['ישנה']);
  });

  it('refuses an unauthenticated caller', async () => {
    const response = await api.get('/notifications', { as: null });

    expect(response.status).toBe(401);
  });
});

describe('marking one read', () => {
  it('stamps it and drops the unread count', async () => {
    const id = await deliver({ employeeId: officeStaff.employeeId });

    const response = await api.post(
      `/notifications/${id}/read`,
      {},
      { as: officeStaff.authUserId },
    );

    expect(expectData<{ read_at: string }>(response).read_at).not.toBeNull();
    expect((await inbox(officeStaff.authUserId)).unread_count).toBe(0);
  });

  it('keeps the first time it was read when the call is repeated', async () => {
    const id = await deliver({ employeeId: officeStaff.employeeId });

    const first = await api.post(`/notifications/${id}/read`, {}, { as: officeStaff.authUserId });
    const second = await api.post(`/notifications/${id}/read`, {}, { as: officeStaff.authUserId });

    // Idempotent by construction, which is why the endpoint needs no key.
    expect(expectData<{ read_at: string }>(second).read_at).toBe(
      expectData<{ read_at: string }>(first).read_at,
    );
  });

  it('needs no idempotency key', async () => {
    const id = await deliver({ employeeId: officeStaff.employeeId });

    const response = await api.post(
      `/notifications/${id}/read`,
      {},
      { as: officeStaff.authUserId, idempotencyKey: null },
    );

    expect(response.status).toBe(200);
  });

  it('says not found for somebody else notification', async () => {
    const id = await deliver({ employeeId: ownerAdmin.employeeId });

    const response = await api.post(`/notifications/${id}/read`, {}, { as: technician.authUserId });

    expect(errorCode(response)).toBe('NOT_FOUND');

    const { rows } = await pool.query<{ read_at: Date | null }>(
      `select read_at from public.notification_deliveries where id = $1`,
      [id],
    );
    expect(rows[0]!.read_at).toBeNull();
  });

  it('says not found for a customer reaching for an employee notification', async () => {
    const id = await deliver({ employeeId: officeStaff.employeeId });

    const response = await api.post(
      `/notifications/${id}/read`,
      {},
      { as: accountOwner.authUserId },
    );

    expect(errorCode(response)).toBe('NOT_FOUND');
  });

  it('says not found for one that does not exist', async () => {
    const response = await api.post(
      `/notifications/${randomUUID()}/read`,
      {},
      { as: officeStaff.authUserId },
    );

    expect(errorCode(response)).toBe('NOT_FOUND');
  });
});

describe('what the business operations queue', () => {
  it('puts a new ticket in the office inbox, from the ticket transaction', async () => {
    const sitePlanId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
    expect(sitePlanId).toBeTruthy();

    const response = await api.post(
      '/tickets',
      { site_id: siteId, title: 'המקרר לא מקרר', description: 'טמפרטורה גבוהה מהרגיל' },
      { as: accountOwner.authUserId },
    );
    expect(response.status).toBe(201);

    const { items } = await inbox(officeStaff.authUserId);

    expect(items.map((item) => item.title)).toEqual(['נפתחה קריאה חדשה']);
    expect(items[0]!.event_type).toBe('ticket_created');
    expect(items[0]!.related_entity_type).toBe('tickets');
  });

  it('does not put it in the customer own inbox', async () => {
    await createTicket(pool, siteId, { createdByEmployeeId: officeStaff.employeeId });

    // The person who opened it does not need telling that they opened it.
    expect((await inbox(accountOwner.authUserId)).items).toEqual([]);
  });
});

/**
 * Several at once (owner instruction 7ד, 2026-09-24: 214 unread and one
 * button per row). Still the caller's own and nobody else's.
 */
describe('marking several read', () => {
  it('marks the chosen ones and leaves the rest', async () => {
    const first = await deliver({ employeeId: officeStaff.employeeId });
    const second = await deliver({ employeeId: officeStaff.employeeId });
    await deliver({ employeeId: officeStaff.employeeId });

    const result = expectData<{ marked: number }>(
      await api.post(
        '/notifications/read',
        { ids: [first, second] },
        { as: officeStaff.authUserId },
      ),
    );

    expect(result.marked).toBe(2);
    expect((await inbox(officeStaff.authUserId)).unread_count).toBe(1);
  });

  it("marks every unread one, and only the caller's", async () => {
    for (let index = 0; index < 4; index += 1) {
      await deliver({ employeeId: officeStaff.employeeId });
    }
    const theirs = await deliver({ employeeId: technician.employeeId });

    const result = expectData<{ marked: number }>(
      await api.post('/notifications/read', { all_unread: true }, { as: officeStaff.authUserId }),
    );

    expect(result.marked).toBe(4);
    expect((await inbox(officeStaff.authUserId)).unread_count).toBe(0);
    expect((await inbox(technician.authUserId)).unread_count).toBe(1);

    // Somebody else's id is not marked, and is not reported as existing.
    const attempt = expectData<{ marked: number }>(
      await api.post('/notifications/read', { ids: [theirs] }, { as: officeStaff.authUserId }),
    );
    expect(attempt.marked).toBe(0);
  });

  it('asks for a choice: ids, or all of them, not both and not neither', async () => {
    const id = await deliver({ employeeId: officeStaff.employeeId });
    for (const body of [{}, { ids: [] }, { ids: [id], all_unread: true }]) {
      expect(
        errorCode(await api.post('/notifications/read', body, { as: officeStaff.authUserId })),
      ).toBe('VALIDATION_FAILED');
    }
  });
});
