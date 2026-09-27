import { DEFAULT_SERVICE_WINDOW, withinServiceWindow } from '@argaman/business-rules';
import type { ServiceWindow } from '@argaman/business-rules';
import { SOS_REMINDER_CEILING_HOURS_AFTER_TARGET } from '@argaman/shared-types';

import { loadContractTerms, windowOfTerms } from './contract-terms.ts';
import type { Database, SqlExecutor } from './database.ts';
import { queueNotifications, recordBusinessEvent } from './events.ts';

/**
 * SOS reminders: the part of STATE_MACHINES.md section 3 that had no code.
 *
 * "Reminders fire on a schedule until `claimed`." The schedule was fixed by
 * the owner on 2026-09-23 (`docs/DECISIONS.md` section 25) and is measured
 * from the moment the call is waiting for somebody:
 *
 *   * **minute 0** — the broadcast the request itself already sends
 *     (`routes/sos.ts`), unchanged and not repeated here;
 *   * **minute 5** — the routed technician and every senior technician;
 *   * **minute 10, then every 5 minutes** — management as well.
 *
 * `claimed` stops it — not `en_route`, which comes after. A request that was
 * escalated is waiting again, for a senior this time, so its clock restarts
 * at the escalation and the same schedule runs until a senior claims it.
 *
 * **The ceiling** (DECISIONS.md section 30, 2026-09-24, amended 2026-09-27).
 * One call sent over two hundred reminders to eight people across twenty
 * hours, at 05:50 among other times. So:
 *
 *   * nothing is sent outside **the site's service window** (section 37): by
 *     default Sunday to Thursday, 07:00-21:00 Jerusalem; a site whose
 *     contract gives it night coverage is reminded at night too, because a
 *     contractual commitment the system does not remind anyone about is
 *     worth nothing. The window is the one the call was opened under
 *     (`contract_terms_id`). The schedule is not paused: when the window
 *     opens the sweep sends the slot the call is in, exactly as a late sweep
 *     does, and carries on;
 *   * the schedule runs from the call's **commitment start**
 *     (`sosCommitmentStart`, section 38), not from the moment it was opened:
 *     a call opened at 05:40 at a site whose window opens at 07:00 gets its
 *     first reminder at 07:05;
 *   * three hours after the arrival target a call stops being reminded about.
 *     It is marked `manual_handling_required_at`, its journal says so, and
 *     management gets **one** notification. The mark is set by the first
 *     sweep inside service hours past the ceiling, so that notification too
 *     never lands at night.
 *
 * Every reminder is one `reminder_sent` row in `sos_escalation_log` (the
 * append-only history Doc 2 section 8 requires), one `sos_reminder_due`
 * business event, and one delivery per recipient on the in-app and push
 * channels. WhatsApp is deliberately not repeated every five minutes: it is
 * deferred (`DECISIONS.md` section 10) and its rows would only pile up.
 *
 * Safe to run twice. The slot a reminder belongs to — minute 5, 10, 15 — is
 * written into the log row, and a slot already logged is never sent again,
 * however many times the sweep runs inside it. A sweep that runs late sends
 * the one reminder the current slot owes, not every slot it missed: three
 * identical messages in a row would teach people to ignore the fourth. The
 * ceiling mark is written once, under a row lock, for the same reason.
 */

export const SOS_REMINDER_INTERVAL_MINUTES = 5;
export const SOS_REMINDER_MANAGEMENT_FROM_MINUTE = 10;
const REMINDER_CHANNELS = ['in_app', 'push'] as const;

interface WaitingRequest {
  id: string;
  site_id: string;
  site_name: string;
  status: 'open' | 'escalated';
  assigned_employee_id: string | null;
  description: string | null;
  requested_at: Date;
  commitment_starts_at: Date;
  contract_terms_id: string | null;
  arrival_target_at: Date;
  escalated_at: Date | null;
}

export interface SosReminderSummary extends Record<string, unknown> {
  /** Requests still waiting for somebody, marked or not. */
  waiting: number;
  reminders_sent: number;
  recipients: number;
  /** Whether the default window (Sunday-Thursday 07:00-21:00) is open now. Informational. */
  within_service_hours: boolean;
  /** Waiting calls left silent on this sweep because their site's window is closed. */
  outside_window: number;
  /** Calls that passed the ceiling on this sweep and were handed to management. */
  marked_manual: number;
}

/** The slot a request is in: 5, 10, 15… or null before the first is due. */
export function reminderSlot(waitingSince: Date, now: Date): number | null {
  const minutes = Math.floor((now.getTime() - waitingSince.getTime()) / 60_000);
  if (minutes < SOS_REMINDER_INTERVAL_MINUTES) return null;
  return Math.floor(minutes / SOS_REMINDER_INTERVAL_MINUTES) * SOS_REMINDER_INTERVAL_MINUTES;
}

/** The moment reminders stop for good: the arrival target plus the ceiling. */
export function reminderCeiling(arrivalTargetAt: Date): Date {
  return new Date(arrivalTargetAt.getTime() + SOS_REMINDER_CEILING_HOURS_AFTER_TARGET * 3_600_000);
}

function slotLabel(slot: number): string {
  return `דקה ${String(slot)}`;
}

async function findRecipients(
  sql: SqlExecutor,
  request: WaitingRequest,
  slot: number,
): Promise<{ id: string }[]> {
  const includeManagement = slot >= SOS_REMINDER_MANAGEMENT_FROM_MINUTE;
  return sql.query<{ id: string }>(
    `select distinct id from public.employees
      where status = 'active' and deleted_at is null
        and (
          id = $1::uuid
          or role = 'senior_technician'
          or ($2::boolean and role = 'owner_admin')
        )`,
    [request.assigned_employee_id, includeManagement],
  );
}

/**
 * Past the ceiling: stop, say so in the journal, tell management once.
 *
 * Returns whether this sweep was the one that marked it — a second sweep, or
 * a concurrent one, finds the mark already set and does nothing.
 */
async function handOverToManagement(
  database: Database,
  request: WaitingRequest,
  now: Date,
): Promise<boolean> {
  return database.transaction(async (tx) => {
    const marked = await tx.query<{ id: string }>(
      `update public.sos_requests
          set manual_handling_required_at = $2::timestamptz
        where id = $1 and manual_handling_required_at is null
          and status in ('open', 'escalated')
        returning id`,
      [request.id, now.toISOString()],
    );
    if (marked.length === 0) return false;

    await tx.query(
      `insert into public.sos_escalation_log
         (sos_request_id, event_type, actor_employee_id, previous_state, new_state, detail, occurred_at)
       values ($1, 'manual_handling_required', null, $2::public.sos_status, $2::public.sos_status,
               $3, $4::timestamptz)`,
      [
        request.id,
        request.status,
        `התזכורות הופסקו ${String(SOS_REMINDER_CEILING_HOURS_AFTER_TARGET)} שעות אחרי יעד ההגעה. הקריאה דורשת טיפול ידני.`,
        now.toISOString(),
      ],
    );

    const eventId = await recordBusinessEvent(tx, {
      type: 'sos_manual_handling_required',
      relatedEntityType: 'sos_requests',
      relatedEntityId: request.id,
      siteId: request.site_id as never,
      payload: { status: request.status, arrival_target_at: request.arrival_target_at },
    });

    const management = await tx.query<{ id: string }>(
      `select id from public.employees
        where status = 'active' and deleted_at is null and role = 'owner_admin'`,
    );
    await queueNotifications(tx, {
      businessEventId: eventId,
      title: 'קריאת חירום דורשת טיפול ידני',
      body: `${request.site_name}: אף אחד לא לקח את הקריאה ${String(SOS_REMINDER_CEILING_HOURS_AFTER_TARGET)} שעות אחרי יעד ההגעה. התזכורות הופסקו.`,
      recipients: management.map((employee) => ({
        type: 'employee' as const,
        id: employee.id,
        channels: REMINDER_CHANNELS,
      })),
    });

    return true;
  });
}

export async function sweepSosReminders(
  database: Database,
  options: { now?: Date } = {},
): Promise<SosReminderSummary> {
  const now = options.now ?? new Date();

  const waiting = await database.query<WaitingRequest & { manual: boolean }>(
    `select s.id, s.site_id, si.name as site_name, s.status::text as status,
            s.assigned_employee_id, s.description, s.requested_at, s.commitment_starts_at,
            s.contract_terms_id, s.arrival_target_at,
            s.escalated_at, s.manual_handling_required_at is not null as manual
       from public.sos_requests s
       join public.sites si on si.id = s.site_id
      where s.deleted_at is null and s.status in ('open', 'escalated')
        -- A demonstration call reminds nobody (DECISIONS.md section 42): the
        -- people on Staging are real, and the demonstration is not.
        and not s.is_demo
      order by s.requested_at`,
  );

  const summary: SosReminderSummary = {
    waiting: waiting.length,
    reminders_sent: 0,
    recipients: 0,
    within_service_hours: withinServiceWindow(now, DEFAULT_SERVICE_WINDOW),
    outside_window: 0,
    marked_manual: 0,
  };

  // The window each call was opened under, read once per terms version.
  const windows = new Map<string, ServiceWindow>();
  const windowOf = async (termsId: string | null): Promise<ServiceWindow> => {
    if (termsId === null) return windowOfTerms(null);
    const cached = windows.get(termsId);
    if (cached !== undefined) return cached;
    const window = windowOfTerms(await loadContractTerms(database, termsId));
    windows.set(termsId, window);
    return window;
  };

  for (const request of waiting) {
    // Handed over already: silence, for good.
    if (request.manual) continue;

    // Outside the site's window nothing is sent for it — no reminder, no
    // hand-over. The hand-over waits for the window too, so it never lands
    // at night on a site that has no night coverage.
    if (!withinServiceWindow(now, await windowOf(request.contract_terms_id))) {
      summary.outside_window += 1;
      continue;
    }

    if (now.getTime() >= reminderCeiling(request.arrival_target_at).getTime()) {
      if (await handOverToManagement(database, request, now)) summary.marked_manual += 1;
      continue;
    }

    // An escalated call is waiting again, for a senior, from the escalation;
    // otherwise the clock is the commitment start (DECISIONS.md section 38).
    const since =
      request.status === 'escalated' && request.escalated_at !== null
        ? request.escalated_at
        : request.commitment_starts_at;
    const slot = reminderSlot(since, now);
    if (slot === null) continue;

    const sent = await database.transaction(async (tx) => {
      /*
       * The call itself, locked, before anything is read about its slot.
       *
       * The dedupe below is one log row per (request, waiting state, slot).
       * Reading it inside a transaction is not enough on its own: when the
       * slot has not been sent there is no row to lock, so two sweeps at the
       * same moment both read "none" and both send — six concurrent sweeps
       * over six calls wrote 243 reminders where 48 were due (found by
       * `tests/integration/job-idempotency.test.ts`, 2026-09-27). Locking the
       * request row makes the second sweep wait for the first to commit, and
       * its next read then sees the row the first one wrote. The lock is the
       * weak kind that does not block a foreign key check, so the log insert
       * below, and anybody else's, is not held up by it.
       *
       * The status is read again under the lock: a call claimed, escalated or
       * handed to management since the sweep's first read is reminded about
       * on its new footing by the next sweep, not on its old one by this.
       */
      const current = await tx.query<{ status: string }>(
        `select status::text as status from public.sos_requests
          where id = $1 and deleted_at is null and manual_handling_required_at is null
          for no key update`,
        [request.id],
      );
      if (current[0]?.status !== request.status) return 0;

      const already = await tx.query<{ id: string }>(
        `select id from public.sos_escalation_log
          where sos_request_id = $1 and event_type = 'reminder_sent'
            and new_state = $2::public.sos_status and detail = $3`,
        [request.id, request.status, slotLabel(slot)],
      );
      if (already.length > 0) return 0;

      const recipients = await findRecipients(tx, request, slot);

      await tx.query(
        `insert into public.sos_escalation_log
           (sos_request_id, event_type, actor_employee_id, previous_state, new_state, detail, occurred_at)
         values ($1, 'reminder_sent', null, $2::public.sos_status, $2::public.sos_status, $3, $4::timestamptz)`,
        [request.id, request.status, slotLabel(slot), now.toISOString()],
      );

      const eventId = await recordBusinessEvent(tx, {
        type: 'sos_reminder_due',
        relatedEntityType: 'sos_requests',
        relatedEntityId: request.id,
        siteId: request.site_id as never,
        payload: { minute: slot, status: request.status, recipients: recipients.length },
      });

      const minutesWaiting = Math.floor((now.getTime() - since.getTime()) / 60_000);
      await queueNotifications(tx, {
        businessEventId: eventId,
        title: 'תזכורת: קריאת חירום ממתינה',
        body: `${request.site_name}: ${request.description ?? 'ללא תיאור'} · ${String(minutesWaiting)} דקות ללא מענה`,
        recipients: recipients.map((employee) => ({
          type: 'employee' as const,
          id: employee.id,
          channels: REMINDER_CHANNELS,
        })),
      });

      return recipients.length;
    });

    summary.reminders_sent += sent > 0 ? 1 : 0;
    summary.recipients += sent;
  }

  return summary;
}
