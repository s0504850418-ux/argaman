import {
  CHANNEL_FAILURE_CUTOFF,
  DELIVERY_LEASE_SECONDS,
  SEND_TIMEOUT_MS,
  leaseUntil,
  planRetry,
} from '@argaman/business-rules';
import { NOTIFICATION_CHANNELS } from '@argaman/shared-types';
import type { BusinessEventType, NotificationChannel } from '@argaman/shared-types';

import type { Database } from './database.ts';
import { activeDeviceTokensFor } from './device-tokens.ts';
import { notificationSinkAdapter } from './notifications/sink.ts';
import type { NotificationDeliveryMode } from './notifications/sink.ts';

/**
 * Sending what the business already decided to send.
 *
 * Doc 2 section 10 separates the business event from its delivery, and this is
 * the delivery half. Nothing here decides who is told anything: the operation
 * that caused the event wrote one `notification_deliveries` row per recipient
 * per channel, inside its own transaction, and this worker's entire job is to
 * get those rows to a provider and record what happened. A change of mind
 * about who should be notified belongs where the row is written, not here.
 *
 * Section 11 asks that every scheduled job be safe to run twice. Two things
 * make that true:
 *
 *   * **Claiming.** A run takes a batch with `for update skip locked` and
 *     stamps a lease on it, so two workers never hold the same row, and a
 *     worker that dies mid-send gives its rows back when the lease expires.
 *   * **At-least-once, deduplicated at the provider.** A crash between the
 *     send and the record leaves a row that will be sent again — that is the
 *     honest guarantee of anything that talks to a network. The adapter is
 *     given the delivery id for exactly this reason: passed as the provider's
 *     own idempotency key, a repeat becomes the same message rather than a
 *     second one. The unique index on (channel, provider_message_id) is the
 *     database saying the same thing.
 *
 * Section 19.13 asks for a timeout, backoff, deduplication and behaviour when
 * the provider is down; the first is here, the second lives in the pure retry
 * policy, the third is the paragraph above, and the fourth is the channel
 * cutoff below.
 *
 * Provider-specific code lives in adapters and reaches this file only as a
 * port, the same arrangement the storage port uses: nothing vendor-shaped is
 * importable from here, so the whole worker can be exercised under Node
 * against a real database with adapters that record what they were asked to
 * send.
 */

export interface NotificationRecipientContact {
  type: 'employee' | 'customer_user';
  id: string;
  fullName: string;
  /** From the employee or customer-user record. Null when nobody recorded one. */
  phone: string | null;
  /** A customer user's own address, or the identity's, for an employee. */
  email: string | null;
}

export interface OutboundNotification {
  /**
   * The delivery row's id.
   *
   * Adapters should pass it to the provider as an idempotency key where the
   * provider has one. It is what makes a retried send the same message.
   */
  deliveryId: string;
  channel: NotificationChannel;
  eventType: BusinessEventType;
  recipient: NotificationRecipientContact;
  title: string;
  body: string;
  /** 1 on the first attempt. */
  attempt: number;
  /**
   * The devices this recipient can be reached on, for the push channel only.
   *
   * Empty on every other channel, and empty on push when the recipient has
   * registered nothing or has been disabled since — a disabled account keeps
   * no devices, and this is where that rule stops a queued message reaching a
   * lock screen after the account behind it was closed.
   *
   * Read at send time rather than stored on the delivery row, because a person
   * may register a new handset between a message being queued and it being
   * sent, and the row would then name a device that is no longer theirs.
   */
  deviceTokens: readonly string[];
}

export interface ChannelSendResult {
  /** The provider's own identifier, used to reconcile a later status callback. */
  providerMessageId?: string | null;
  /**
   * True when handing the message over is the same as it arriving — the in-app
   * channel, where the row the reader sees is the delivery itself. An external
   * provider leaves this alone: it has accepted the message, not delivered it.
   */
  delivered?: boolean;
}

export interface NotificationChannelAdapter {
  /**
   * Sends one notification, or throws.
   *
   * A thrown error's message is recorded in `failure_reason`, so an adapter
   * must never put a credential, a token or a signed URL in one (Doc 2
   * section 19.12 forbids those in any log).
   */
  send: (notification: OutboundNotification) => Promise<ChannelSendResult>;
}

/** The adapters a deployment has configured. A missing channel is not sent. */
export type NotificationAdapters = Partial<Record<NotificationChannel, NotificationChannelAdapter>>;

/**
 * The in-app channel, which has no provider.
 *
 * The row in `notification_deliveries` is the notification: the inbox reads it
 * directly, so handing it over and it arriving are the same moment. Dispatch
 * exists for it anyway, so that every row reaches a terminal status and a
 * genuinely stuck queue is visible as one.
 */
export const inAppAdapter: NotificationChannelAdapter = {
  send: () => Promise.resolve({ delivered: true }),
};

/**
 * A push send with nothing to send to.
 *
 * Thrown by a push adapter when the recipient has no registered device, so the
 * delivery fails and retries rather than being recorded as sent to nobody. It
 * is a real outcome: somebody who has never opened the app, or whose account
 * was disabled between the message being queued and this attempt.
 */
export class NoRegisteredDeviceError extends Error {
  constructor() {
    super('the recipient has no registered device');
    this.name = 'NoRegisteredDeviceError';
  }
}

export interface DispatchOptions {
  adapters: NotificationAdapters;
  /** `live` when left out: the behaviour before the switch existed. */
  mode?: NotificationDeliveryMode;
  now?: Date;
  /** How many deliveries one run claims. */
  batchSize?: number;
  /**
   * Elapsed milliseconds, for the run's own lease budget. Real time by
   * default; a test stands in for a slow provider by advancing it rather
   * than by waiting minutes.
   */
  clock?: () => number;
}

export interface DispatchSummary {
  /** The environment switch this run obeyed. */
  mode: NotificationDeliveryMode;
  attempted: number;
  sent: number;
  failed: number;
  /** Failures that used the last attempt and will never be tried again. */
  exhausted: number;
  /** Claimed but not attempted, because the channel looked to be down. */
  released: number;
  /** Of `sent`, how many went to the sink rather than to a provider. */
  sunk: number;
  /** Waiting deliveries on channels this deployment has no adapter for. */
  unconfigured: Partial<Record<NotificationChannel, number>>;
}

const DEFAULT_BATCH_SIZE = 50;

/**
 * How long a run may keep starting sends: the lease, less one send's timeout
 * and a margin for the bookkeeping around it.
 *
 * A run claims its whole batch up front and sends one row at a time, and the
 * lease is the only thing keeping the next run off the rows it has not
 * reached yet. Fifty rows at up to ten seconds each is longer than the
 * five-minute lease — and the channel cutoff does not bound it, because it
 * counts consecutive failures only — so a run working a slow provider could
 * still be sending rows the next scheduled run had re-claimed and sent: the
 * same message twice. Stopping while every send started is certain to end
 * inside the lease, and giving the rest back, closes that
 * (`tests/integration/job-idempotency.test.ts`, 2026-09-27).
 */
const LEASE_MARGIN_MS = 30_000;
const SEND_BUDGET_MS = DELIVERY_LEASE_SECONDS * 1000 - SEND_TIMEOUT_MS - LEASE_MARGIN_MS;
const MAX_FAILURE_REASON_LENGTH = 500;

interface ClaimedRow {
  id: string;
  channel: NotificationChannel;
  event_type: BusinessEventType;
  title: string;
  body: string;
  retry_count: number;
  recipient_type: 'employee' | 'customer_user';
  recipient_employee_id: string | null;
  recipient_customer_user_id: string | null;
  full_name: string | null;
  phone: string | null;
  email: string | null;
  previous_retry_at: Date | null;
  /** The delivery belongs to a test SOS call: the sink, on every channel. */
  test_mode: boolean;
}

/**
 * Whatever the adapter threw, in one short line fit to store.
 *
 * Trimmed because `failure_reason` is read by a person scanning a list, and a
 * provider's stack trace is not that.
 */
function failureReasonOf(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/\s+/g, ' ').trim().slice(0, MAX_FAILURE_REASON_LENGTH);
}

async function sendWithTimeout(
  adapter: NotificationChannelAdapter,
  notification: OutboundNotification,
): Promise<ChannelSendResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    return await Promise.race([
      adapter.send(notification),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(`the ${notification.channel} provider did not answer within the timeout`),
          );
        }, SEND_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Claims a batch of due deliveries and returns them with their recipient.
 *
 * "Due" is a pending delivery whose lease has expired or that never had one,
 * or a failed delivery whose retry time has come. Claiming stamps a lease into
 * `next_retry_at`, which already means "not before this time" — so a claimed
 * row is invisible to every other worker without a status the schema does not
 * have.
 *
 * `routable` says whether an ordinary delivery on these channels has
 * somewhere to go this run. A test call's delivery always does — the sink —
 * so it is claimed on every channel, including one with no adapter.
 */
async function claimDue(
  database: Database,
  channels: readonly NotificationChannel[],
  now: Date,
  lease: string,
  batchSize: number,
  routable: boolean,
): Promise<ClaimedRow[]> {
  return database.query<ClaimedRow>(
    `with due as (
       select id, next_retry_at
         from public.notification_deliveries
        where channel = any($1::public.notification_channel[])
          and ($5::boolean or test_mode)
          and ((status = 'pending' and (next_retry_at is null or next_retry_at <= $2::timestamptz))
            or (status = 'failed' and next_retry_at is not null and next_retry_at <= $2::timestamptz))
        order by created_at
        limit $4
        for update skip locked
     ),
     claimed as (
       update public.notification_deliveries d
          set next_retry_at = $3::timestamptz
        where d.id in (select id from due)
        returning d.id, d.channel, d.business_event_id, d.title, d.body, d.retry_count,
                  d.recipient_type, d.recipient_employee_id, d.recipient_customer_user_id,
                  d.test_mode
     )
     select c.id, c.channel::text as channel, e.event_type::text as event_type,
            c.title, c.body, c.retry_count, c.recipient_type::text as recipient_type,
            c.recipient_employee_id, c.recipient_customer_user_id,
            coalesce(emp.full_name, cu.full_name) as full_name,
            coalesce(emp.phone, cu.phone) as phone,
            coalesce(cu.email, au.email) as email,
            due.next_retry_at as previous_retry_at,
            c.test_mode
       from claimed c
       join due on due.id = c.id
       join public.business_events e on e.id = c.business_event_id
       left join public.employees emp on emp.id = c.recipient_employee_id
       left join public.customer_users cu on cu.id = c.recipient_customer_user_id
       left join auth.users au on au.id = emp.auth_user_id`,
    [channels, now.toISOString(), lease, batchSize, routable],
  );
}

async function countUnconfigured(
  database: Database,
  channels: readonly NotificationChannel[],
): Promise<Partial<Record<NotificationChannel, number>>> {
  // A test call's delivery is never unconfigured: it goes to the sink.
  const rows = await database.query<{ channel: NotificationChannel; count: string }>(
    `select channel::text as channel, count(*)::text as count
       from public.notification_deliveries
      where channel <> all($1::public.notification_channel[])
        and not test_mode
        and (status = 'pending' or (status = 'failed' and next_retry_at is not null))
      group by channel`,
    [channels],
  );

  const counts: Partial<Record<NotificationChannel, number>> = {};
  for (const row of rows) counts[row.channel] = Number(row.count);
  return counts;
}

/**
 * Sends every delivery that is due, on every channel with an adapter.
 *
 * Deliveries on channels this deployment has no adapter for are neither
 * claimed nor failed: nothing was attempted, so calling it a failure would be
 * a lie, and burning a retry on it would exhaust the attempts of a message
 * that could still be sent once the channel is configured. They are counted
 * and reported instead.
 *
 * Two things send to the sink instead of an adapter (release gates item 25):
 * the `sink` mode, for every external channel, and a test SOS call, for every
 * channel of every one of its deliveries. Either way the delivery goes
 * through the same claim, lease, attempt and status as a live one — the path
 * is exercised whole — and the only thing missing is the provider.
 */
export async function dispatchNotifications(
  database: Database,
  options: DispatchOptions,
): Promise<DispatchSummary> {
  const now = options.now ?? new Date();
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const mode = options.mode ?? 'live';

  /*
   * Where an ordinary delivery on each channel goes this run. In sink mode
   * every external channel has somewhere to go — the sink — adapter or not,
   * and the adapter it does have is never called. In-app keeps its adapter.
   */
  const sinkForEnvironment = notificationSinkAdapter(database, 'environment');
  const sinkForTestCall = notificationSinkAdapter(database, 'test_call');
  const routeOf = (
    channel: NotificationChannel,
  ): { adapter: NotificationChannelAdapter; sunk: boolean } | undefined => {
    if (mode === 'sink' && channel !== 'in_app') return { adapter: sinkForEnvironment, sunk: true };
    const adapter = options.adapters[channel];
    return adapter === undefined ? undefined : { adapter, sunk: false };
  };
  const routableChannels = NOTIFICATION_CHANNELS.filter(
    (channel) => routeOf(channel) !== undefined,
  );
  const clock = options.clock ?? (() => Date.now());
  const startedAt = clock();
  // The lease every row of this run was stamped with, so a row is only ever
  // given back by the run that still holds it.
  const lease = leaseUntil(now).toISOString();

  const summary: DispatchSummary = {
    mode,
    attempted: 0,
    sent: 0,
    failed: 0,
    exhausted: 0,
    released: 0,
    sunk: 0,
    unconfigured: await countUnconfigured(database, routableChannels),
  };

  /*
   * One batch per channel, not one batch shared.
   *
   * Seen on Staging on 2026-09-23: push had an adapter and no registered
   * device, so every push row failed and came back due a minute later —
   * older than any new in-app row, and so first in a shared batch ordered by
   * age. Three failures tripped the cutoff, the rest of the batch was
   * released, and in-app deliveries starved behind a channel that had
   * nothing to do with them. A channel now claims its own batch; a broken
   * one exhausts its own retries and touches nothing else.
   *
   * Every channel is visited: one with no route this run still carries the
   * deliveries of a test call, and those go to the sink.
   */
  const claimed: ClaimedRow[] = [];
  for (const channel of NOTIFICATION_CHANNELS) {
    claimed.push(
      ...(await claimDue(
        database,
        [channel],
        now,
        lease,
        batchSize,
        routeOf(channel) !== undefined,
      )),
    );
  }
  // Counted per destination: a sink that failed says nothing about a provider.
  const consecutiveFailures = new Map<string, number>();

  for (const row of claimed) {
    const route = row.test_mode ? { adapter: sinkForTestCall, sunk: true } : routeOf(row.channel);
    const adapter = route?.adapter;
    const failureKey = `${route?.sunk === true ? 'sink' : 'provider'}:${row.channel}`;

    if (
      adapter === undefined ||
      (consecutiveFailures.get(failureKey) ?? 0) >= CHANNEL_FAILURE_CUTOFF ||
      clock() - startedAt > SEND_BUDGET_MS
    ) {
      // The channel looks to be down, or this run is out of lease. Give the
      // row back at the time it would have been due anyway, so the next run
      // finds it rather than the lease holding a working message hostage —
      // unless another run has claimed it since, in which case it is theirs.
      await database.query(
        `update public.notification_deliveries set next_retry_at = $2::timestamptz
          where id = $1 and next_retry_at = $3::timestamptz`,
        [
          row.id,
          row.previous_retry_at === null ? null : row.previous_retry_at.toISOString(),
          lease,
        ],
      );
      summary.released += 1;
      continue;
    }

    summary.attempted += 1;

    const recipientId = row.recipient_employee_id ?? row.recipient_customer_user_id ?? '';
    // Asked for only where it means something. Every other channel addresses a
    // person; push addresses a device.
    const deviceTokens =
      row.channel === 'push' && recipientId !== ''
        ? await activeDeviceTokensFor(database, { type: row.recipient_type, id: recipientId })
        : [];

    try {
      const result = await sendWithTimeout(adapter, {
        deliveryId: row.id,
        channel: row.channel,
        eventType: row.event_type,
        recipient: {
          type: row.recipient_type,
          id: recipientId,
          fullName: row.full_name ?? '',
          phone: row.phone,
          email: row.email,
        },
        title: row.title,
        body: row.body,
        attempt: row.retry_count + 1,
        deviceTokens,
      });

      const status = result.delivered === true ? 'delivered' : 'sent';

      await database.query(
        `update public.notification_deliveries
            set status = $2::public.notification_delivery_status,
                sent_at = coalesce(sent_at, $3::timestamptz),
                delivered_at = case when $2 = 'delivered' then $3::timestamptz else delivered_at end,
                provider_message_id = coalesce($4, provider_message_id),
                failure_reason = null,
                next_retry_at = null
          where id = $1`,
        [row.id, status, now.toISOString(), result.providerMessageId ?? null],
      );

      consecutiveFailures.set(failureKey, 0);
      summary.sent += 1;
      if (route?.sunk === true) summary.sunk += 1;
    } catch (error) {
      const plan = planRetry(row.retry_count, now);

      await database.query(
        `update public.notification_deliveries
            set status = 'failed', retry_count = $2, failure_reason = $3,
                next_retry_at = $4::timestamptz
          where id = $1`,
        [row.id, plan.retryCount, failureReasonOf(error), plan.nextRetryAt?.toISOString() ?? null],
      );

      // A recipient with no handset says nothing about the provider, so it
      // does not count toward the provider looking down. It did until
      // 2026-09-27: on Staging, where nobody has a device registered, three
      // such rows tripped the cutoff on every run and released the other 47,
      // and 1,723 push deliveries sat pending for four days behind them. The
      // sink keeps counting every failure: a sink that fails is the sink.
      const aboutThePerson = route?.sunk !== true && error instanceof NoRegisteredDeviceError;
      if (!aboutThePerson) {
        consecutiveFailures.set(failureKey, (consecutiveFailures.get(failureKey) ?? 0) + 1);
      }
      summary.failed += 1;
      if (plan.exhausted) summary.exhausted += 1;
    }
  }

  return summary;
}
