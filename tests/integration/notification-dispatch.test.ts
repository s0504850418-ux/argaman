import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { MAX_DELIVERY_ATTEMPTS, RETRY_BACKOFF_SECONDS } from '@argaman/business-rules';
import { dispatchNotifications, inAppAdapter } from '@argaman/server-core';
import type {
  ChannelSendResult,
  NotificationAdapters,
  NotificationChannelAdapter,
  OutboundNotification,
} from '@argaman/server-core';
import type { NotificationChannel } from '@argaman/shared-types';

import { pgDatabase } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The delivery worker.
 *
 * Doc 2 §11 asks that a scheduled job be safe to run twice and §19.13 asks
 * every external channel for a timeout, backoff, deduplication and sane
 * behaviour when the provider is down. Those four sentences are what these
 * cases check, against a real database and adapters that record what they were
 * handed rather than against a mock of the worker itself.
 *
 * No case here asserts *who* gets notified. That decision belongs to the
 * business operation that wrote the delivery row, and the worker is not
 * allowed an opinion about it.
 */

/** An adapter that records what it was asked to send. */
function recordingAdapter(
  result: ChannelSendResult = {},
): NotificationChannelAdapter & { sent: OutboundNotification[] } {
  const sent: OutboundNotification[] = [];
  return {
    sent,
    send: (notification) => {
      sent.push(notification);
      return Promise.resolve(result);
    },
  };
}

/** An adapter standing in for a provider that is down. */
function failingAdapter(message = 'provider unavailable'): NotificationChannelAdapter & {
  attempts: OutboundNotification[];
} {
  const attempts: OutboundNotification[] = [];
  return {
    attempts,
    send: (notification) => {
      attempts.push(notification);
      return Promise.reject(new Error(message));
    },
  };
}

interface DeliveryRow {
  id: string;
  status: string;
  retry_count: number;
  failure_reason: string | null;
  provider_message_id: string | null;
  next_retry_at: Date | null;
  sent_at: Date | null;
  delivered_at: Date | null;
}

let pool: Pool;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteId: string;
let eventId: string;

const NOW = new Date('2026-03-01T09:00:00.000Z');

async function queue(
  channel: NotificationChannel,
  recipient: { employeeId?: string; customerUserId?: string } = {},
): Promise<string> {
  const inserted = await pool.query<{ id: string }>(
    `insert into public.notification_deliveries
       (business_event_id, recipient_type, recipient_employee_id, recipient_customer_user_id,
        channel, title, body)
     values ($1, $2, $3, $4, $5::public.notification_channel, 'טכנאי בדרך', 'הטכנאי יצא לאתר')
     returning id`,
    [
      eventId,
      recipient.customerUserId === undefined ? 'employee' : 'customer_user',
      recipient.customerUserId === undefined
        ? (recipient.employeeId ?? officeStaff.employeeId)
        : null,
      recipient.customerUserId ?? null,
      channel,
    ],
  );
  return inserted.rows[0]!.id;
}

async function readDelivery(id: string): Promise<DeliveryRow> {
  const { rows } = await pool.query<DeliveryRow>(
    `select id, status::text as status, retry_count, failure_reason, provider_message_id,
            next_retry_at, sent_at, delivered_at
       from public.notification_deliveries where id = $1`,
    [id],
  );
  return rows[0]!;
}

function dispatch(adapters: NotificationAdapters, at: Date = NOW, batchSize = 50) {
  return dispatchNotifications(pgDatabase(pool), { adapters, now: at, batchSize });
}

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);

  ownerAdmin = await createEmployee(pool, 'owner_admin');
  officeStaff = await createEmployee(pool, 'office_staff');

  const customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');

  await pool.query(`update public.employees set phone = '050-1111111' where id = $1`, [
    officeStaff.employeeId,
  ]);
  await pool.query(
    `update public.customer_users set phone = '052-2222222', email = 'owner@bakery.test' where id = $1`,
    [accountOwner.customerUserId],
  );

  const event = await pool.query<{ id: string }>(
    `insert into public.business_events
       (event_type, related_entity_type, related_entity_id, site_id, payload)
     values ('technician_en_route', 'visits', gen_random_uuid(), $1, '{}'::jsonb)
     returning id`,
    [siteId],
  );
  eventId = event.rows[0]!.id;
});

describe('sending', () => {
  it('hands a waiting delivery to the adapter for its channel', async () => {
    const id = await queue('whatsapp');
    const whatsapp = recordingAdapter({ providerMessageId: 'wamid.123' });

    const summary = await dispatch({ whatsapp });

    expect(summary).toMatchObject({ attempted: 1, sent: 1, failed: 0 });
    expect(whatsapp.sent).toHaveLength(1);
    expect(whatsapp.sent[0]).toMatchObject({
      deliveryId: id,
      channel: 'whatsapp',
      eventType: 'technician_en_route',
      title: 'טכנאי בדרך',
      attempt: 1,
    });
  });

  it('records what the provider called it, for a later status callback', async () => {
    const id = await queue('sms');

    await dispatch({ sms: recordingAdapter({ providerMessageId: 'SM-9' }) });

    const row = await readDelivery(id);
    expect(row.status).toBe('sent');
    expect(row.provider_message_id).toBe('SM-9');
    expect(row.sent_at).not.toBeNull();
    // Accepted by the provider is not the same as arrived.
    expect(row.delivered_at).toBeNull();
    expect(row.next_retry_at).toBeNull();
  });

  it('treats an in-app delivery as arrived, because the row is the notification', async () => {
    const id = await queue('in_app');

    await dispatch({ in_app: inAppAdapter });

    const row = await readDelivery(id);
    expect(row.status).toBe('delivered');
    expect(row.delivered_at).not.toBeNull();
  });

  it('gives the adapter the recipient it needs to reach', async () => {
    await queue('whatsapp', { customerUserId: accountOwner.customerUserId });
    const whatsapp = recordingAdapter();

    await dispatch({ whatsapp });

    expect(whatsapp.sent[0]!.recipient).toMatchObject({
      type: 'customer_user',
      id: accountOwner.customerUserId,
      phone: '052-2222222',
      email: 'owner@bakery.test',
    });
  });

  it('finds a staff address through the identity, which is where it lives', async () => {
    await queue('email', { employeeId: officeStaff.employeeId });
    const email = recordingAdapter();

    await dispatch({ email });

    // `employees` has no email column; the person's address belongs to the one
    // central identity Doc 2 §2 requires.
    expect(email.sent[0]!.recipient.email).toContain('@');
    expect(email.sent[0]!.recipient.phone).toBe('050-1111111');
  });

  it('sends nothing twice, however often the job runs', async () => {
    await queue('whatsapp');
    const whatsapp = recordingAdapter();

    await dispatch({ whatsapp });
    await dispatch({ whatsapp });
    await dispatch({ whatsapp });

    expect(whatsapp.sent).toHaveLength(1);
  });

  it('leaves a channel with no adapter alone and says how many are waiting', async () => {
    const id = await queue('push');
    await queue('push', { employeeId: ownerAdmin.employeeId });

    const summary = await dispatch({ in_app: inAppAdapter });

    // Nothing was attempted, so calling it a failure would be untrue and would
    // spend an attempt of a message that can still be sent once the channel is
    // configured.
    expect(summary.unconfigured).toEqual({ push: 2 });
    expect(summary.attempted).toBe(0);

    const row = await readDelivery(id);
    expect(row.status).toBe('pending');
    expect(row.retry_count).toBe(0);
  });

  it('does nothing at all when no channel is configured', async () => {
    await queue('whatsapp');

    const summary = await dispatch({});

    expect(summary.attempted).toBe(0);
    expect(summary.unconfigured).toEqual({ whatsapp: 1 });
  });
});

describe('failing', () => {
  it('records the reason and when it will try again', async () => {
    const id = await queue('whatsapp');

    const summary = await dispatch({ whatsapp: failingAdapter('provider returned 503') });

    expect(summary).toMatchObject({ attempted: 1, sent: 0, failed: 1, exhausted: 0 });

    const row = await readDelivery(id);
    expect(row.status).toBe('failed');
    expect(row.retry_count).toBe(1);
    expect(row.failure_reason).toBe('provider returned 503');
    expect(row.next_retry_at?.toISOString()).toBe(
      new Date(NOW.getTime() + RETRY_BACKOFF_SECONDS[0] * 1000).toISOString(),
    );
  });

  it('waits for the retry time before trying again', async () => {
    await queue('whatsapp');
    const whatsapp = failingAdapter();

    await dispatch({ whatsapp }, NOW);
    await dispatch({ whatsapp }, new Date(NOW.getTime() + 30_000));

    // Backoff means backoff: the second run is inside the first delay.
    expect(whatsapp.attempts).toHaveLength(1);
  });

  it('tries again once the retry time has come', async () => {
    await queue('whatsapp');
    const whatsapp = failingAdapter();

    await dispatch({ whatsapp }, NOW);
    await dispatch({ whatsapp }, new Date(NOW.getTime() + 120_000));

    expect(whatsapp.attempts).toHaveLength(2);
    expect(whatsapp.attempts[1]!.attempt).toBe(2);
  });

  it('gives up after the last attempt and leaves the failure visible', async () => {
    const id = await queue('whatsapp');
    const whatsapp = failingAdapter();

    let at = NOW;
    for (let attempt = 0; attempt < MAX_DELIVERY_ATTEMPTS; attempt += 1) {
      await dispatch({ whatsapp }, at);
      at = new Date(at.getTime() + 7200_000);
    }

    expect(whatsapp.attempts).toHaveLength(MAX_DELIVERY_ATTEMPTS);

    const row = await readDelivery(id);
    expect(row.retry_count).toBe(MAX_DELIVERY_ATTEMPTS);
    expect(row.next_retry_at).toBeNull();
    // Still failed, still there. Doc 2 §19.12 wants notification failures the
    // team can see rather than rows that quietly disappear.
    expect(row.status).toBe('failed');

    await dispatch({ whatsapp }, new Date(at.getTime() + 86_400_000));
    expect(whatsapp.attempts).toHaveLength(MAX_DELIVERY_ATTEMPTS);
  });

  it('succeeds cleanly after an earlier failure', async () => {
    const id = await queue('whatsapp');

    await dispatch({ whatsapp: failingAdapter() }, NOW);
    await dispatch({ whatsapp: recordingAdapter() }, new Date(NOW.getTime() + 120_000));

    const row = await readDelivery(id);
    expect(row.status).toBe('sent');
    expect(row.failure_reason).toBeNull();
    expect(row.next_retry_at).toBeNull();
  });

  it('keeps a provider stack trace out of the record', async () => {
    const id = await queue('sms');
    const noisy = `line one\n  line two\n${'x'.repeat(900)}`;

    await dispatch({ sms: failingAdapter(noisy) });

    const row = await readDelivery(id);
    expect(row.failure_reason!.length).toBeLessThanOrEqual(500);
    expect(row.failure_reason).not.toContain('\n');
  });

  it('stops working a channel that is plainly down and leaves the rest due', async () => {
    for (let index = 0; index < 6; index += 1) await queue('whatsapp');
    const whatsapp = failingAdapter();

    const summary = await dispatch({ whatsapp });

    // Three consecutive failures is enough to conclude the provider is down;
    // spending the whole run timing out would delay the channels that work.
    expect(whatsapp.attempts).toHaveLength(3);
    expect(summary.released).toBe(3);

    const { rows } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.notification_deliveries
        where status = 'pending' and next_retry_at is null`,
      [],
    );
    // The untouched ones are due again immediately rather than held by a lease.
    expect(Number(rows[0]!.count)).toBe(3);
  });

  it('does not let one dead channel hold up a working one', async () => {
    await queue('whatsapp');
    await queue('in_app');
    const whatsapp = failingAdapter();

    const summary = await dispatch({ whatsapp, in_app: inAppAdapter });

    expect(summary.sent).toBe(1);
    expect(summary.failed).toBe(1);
  });

  it('fails a provider that never answers', async () => {
    const id = await queue('sms');
    const hanging: NotificationChannelAdapter = { send: () => new Promise<never>(() => undefined) };

    await dispatch({ sms: hanging });

    const row = await readDelivery(id);
    expect(row.status).toBe('failed');
    expect(row.failure_reason).toContain('timeout');
  });
});

describe('claiming', () => {
  it('takes only the batch it was asked for', async () => {
    for (let index = 0; index < 5; index += 1) await queue('whatsapp');
    const whatsapp = recordingAdapter();

    const summary = await dispatch({ whatsapp }, NOW, 2);

    expect(summary.attempted).toBe(2);
    expect(whatsapp.sent).toHaveLength(2);
  });

  it('holds a claimed delivery for the lease, so two workers never share one', async () => {
    await queue('whatsapp');
    const whatsapp = recordingAdapter();

    // Two runs at the same instant: one claims the row, the other finds a
    // lease in the future and takes nothing.
    const [first, second] = await Promise.all([dispatch({ whatsapp }), dispatch({ whatsapp })]);

    expect(first.attempted + second.attempted).toBe(1);
    expect(whatsapp.sent).toHaveLength(1);
  });
});

describe('push, which addresses a device rather than a person', () => {
  const registerDevice = async (
    owner: { employeeId?: string; customerUserId?: string },
    token: string,
  ) => {
    await pool.query(
      `insert into public.device_tokens
         (owner_type, owner_employee_id, owner_customer_user_id, platform, token)
       values ($1::public.actor_type, $2, $3, 'android', $4)`,
      [
        owner.customerUserId === undefined ? 'employee' : 'customer_user',
        owner.employeeId ?? null,
        owner.customerUserId ?? null,
        token,
      ],
    );
  };

  it('hands the adapter every device the recipient has registered', async () => {
    await registerDevice({ employeeId: officeStaff.employeeId }, 'office-phone-token');
    await registerDevice({ employeeId: officeStaff.employeeId }, 'office-tablet-token');
    await queue('push');
    const push = recordingAdapter();

    await dispatch({ push });

    expect(push.sent[0]?.deviceTokens.slice().sort()).toEqual([
      'office-phone-token',
      'office-tablet-token',
    ]);
  });

  it('hands nothing to a channel that does not address devices', async () => {
    await registerDevice({ employeeId: officeStaff.employeeId }, 'office-phone-token');
    await queue('whatsapp');
    const whatsapp = recordingAdapter();

    await dispatch({ whatsapp });

    // WhatsApp addresses a telephone number. Reading the registry for it would
    // be a query nobody needs on every message.
    expect(whatsapp.sent[0]?.deviceTokens).toEqual([]);
  });

  it('hands nothing for a revoked device', async () => {
    await registerDevice({ employeeId: officeStaff.employeeId }, 'old-handset-token');
    await pool.query(`update public.device_tokens set revoked_at = now()`);
    await queue('push');
    const push = recordingAdapter();

    await dispatch({ push });

    expect(push.sent[0]?.deviceTokens).toEqual([]);
  });

  it('hands nothing for an account disabled since the message was queued', async () => {
    /*
     * The gap push would otherwise leave open. Every other route in is shut on
     * the next request — the actor resolves to nothing, the RLS helpers to
     * NULL — but a queued push does not go through either, and would arrive on
     * a lock screen after the account behind it was closed.
     */
    await registerDevice({ customerUserId: accountOwner.customerUserId }, 'customer-phone-token');
    await queue('push', { customerUserId: accountOwner.customerUserId });
    await pool.query(`update public.customer_users set status = 'disabled' where id = $1`, [
      accountOwner.customerUserId,
    ]);
    const push = recordingAdapter();

    await dispatch({ push });

    expect(push.sent[0]?.deviceTokens).toEqual([]);
  });

  it('reads the registry at send time, not at queue time', async () => {
    // Somebody registers a new handset between the message being written and
    // the worker running. The row names a person; the device list is asked for
    // when it is needed.
    await queue('push');
    await registerDevice({ employeeId: officeStaff.employeeId }, 'brand-new-token');
    const push = recordingAdapter();

    await dispatch({ push });

    expect(push.sent[0]?.deviceTokens).toEqual(['brand-new-token']);
  });
});

/*
 * Seen on Staging on 2026-09-23: push had an adapter and no registered device,
 * every push row failed and came back due a minute later, and — being older
 * than any new in-app row — filled a shared batch, tripped the cutoff, and left
 * the in-app deliveries behind it unsent. A channel claims its own batch now.
 */
describe('a broken channel does not starve another', () => {
  it('sends the in-app deliveries even when older push rows keep failing', async () => {
    const pushIds: string[] = [];
    for (let index = 0; index < 60; index += 1) pushIds.push(await queue('push'));
    const inApp = [await queue('in_app'), await queue('in_app'), await queue('in_app')];

    const summary = await dispatch(
      { in_app: inAppAdapter, push: failingAdapter('no registered device') },
      NOW,
      50,
    );

    expect(summary.sent).toBe(3);
    for (const id of inApp) expect((await readDelivery(id)).status).toBe('delivered');

    // Push: three attempts before the cutoff, the rest of its own batch
    // released for the next run — and none of that touched in-app.
    expect(summary.failed).toBe(3);
    expect(summary.attempted).toBe(6);
    expect(summary.released).toBe(47);
    const pushStatuses = await Promise.all(pushIds.map((id) => readDelivery(id)));
    expect(pushStatuses.filter((row) => row.status === 'failed')).toHaveLength(3);
    expect(pushStatuses.filter((row) => row.status === 'pending')).toHaveLength(57);
  });
});
