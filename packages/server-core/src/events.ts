import type { BusinessEventType, SiteId } from '@argaman/shared-types';

import type { Database, SqlExecutor } from './database.ts';

/**
 * Business events, separate from their delivery.
 *
 * Doc 2 section 10 keeps these two apart on purpose: "a visit was scheduled" is
 * a fact about the business, while "a WhatsApp message was sent to this number
 * and failed twice" is a fact about a delivery attempt. One event fans out to
 * several channels, each with its own outcome and retry state, and the event
 * stays true even when every channel fails.
 *
 * Events are recorded inside the same transaction as the change that caused
 * them, so an event never describes something that was rolled back. Delivery
 * happens afterwards, outside the transaction, because a slow provider must
 * never hold a database lock open.
 */

export interface BusinessEventInput {
  type: BusinessEventType;
  relatedEntityType: string;
  relatedEntityId: string;
  siteId?: SiteId | null;
  payload?: Record<string, unknown>;
}

export async function recordBusinessEvent(
  sql: SqlExecutor,
  event: BusinessEventInput,
): Promise<string> {
  const rows = await sql.query<{ id: string }>(
    `insert into public.business_events
       (event_type, related_entity_type, related_entity_id, site_id, payload)
     values ($1, $2, $3, $4, $5)
     returning id`,
    [
      event.type,
      event.relatedEntityType,
      event.relatedEntityId,
      event.siteId ?? null,
      JSON.stringify(event.payload ?? {}),
    ],
  );
  return rows[0]!.id;
}

export interface NotificationRecipient {
  type: 'employee' | 'customer_user';
  id: string;
  channels: readonly ('in_app' | 'push' | 'whatsapp' | 'sms' | 'email')[];
}

/**
 * Queues one delivery row per recipient per channel.
 *
 * Rows start `pending` and are picked up by the delivery worker. Writing them
 * here rather than sending inline means a provider outage delays a
 * notification instead of failing the business operation that triggered it —
 * a customer's ticket should not fail to be created because WhatsApp is down.
 */
export async function queueNotifications(
  sql: SqlExecutor,
  input: {
    businessEventId: string;
    title: string;
    body: string;
    recipients: readonly NotificationRecipient[];
  },
): Promise<number> {
  let queued = 0;

  for (const recipient of input.recipients) {
    for (const channel of recipient.channels) {
      await sql.query(
        `insert into public.notification_deliveries
           (business_event_id, recipient_type, recipient_employee_id,
            recipient_customer_user_id, channel, title, body)
         values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          input.businessEventId,
          recipient.type,
          recipient.type === 'employee' ? recipient.id : null,
          recipient.type === 'customer_user' ? recipient.id : null,
          channel,
          input.title,
          input.body,
        ],
      );
      queued += 1;
    }
  }

  if (queued > 0) queueWatchers.get(sql)?.();
  return queued;
}

/**
 * Who wants to know that a request queued deliveries.
 *
 * Keyed by the executor object itself, so the signal needs nothing from the
 * callers of `queueNotifications`: every one of them already passes the
 * executor it was handed, and a handler's executor is one the request
 * pipeline made. Weak, so a finished request's executors are forgotten with
 * it.
 */
const queueWatchers = new WeakMap<SqlExecutor, () => void>();

/**
 * The same database, reporting when deliveries are queued through it.
 *
 * Owner instruction, round 2a item 1 (2026-09-29): a notification goes out
 * within seconds, so the request pipeline wants to start a dispatch after a
 * request that queued one (router.ts, `notificationsQueued`). The signal comes
 * from here, the one place a delivery row is written, rather than from a flag
 * each handler would have to remember to set.
 *
 * `onQueued` is called while the handler's transaction is still open — it
 * only marks the request. Acting on it is the router's business, after the
 * handler has returned and every transaction has committed or rolled back.
 */
export function watchNotificationQueue(database: Database, onQueued: () => void): Database {
  const watch = (executor: SqlExecutor): SqlExecutor => {
    const watched: SqlExecutor = {
      query: <TRow>(text: string, params?: readonly unknown[]) =>
        executor.query<TRow>(text, params),
    };
    queueWatchers.set(watched, onQueued);
    return watched;
  };

  const watched: Database = {
    ...watch(database),
    transaction: <T>(work: (tx: SqlExecutor) => Promise<T>) =>
      database.transaction((tx) => work(watch(tx))),
  };
  queueWatchers.set(watched, onQueued);
  return watched;
}
