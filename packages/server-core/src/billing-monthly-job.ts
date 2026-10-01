import { randomUUID } from 'node:crypto';

import {
  advanceBillingPeriodFor,
  businessDate,
  formatForDisplay,
  previousBillingPeriod,
  sum,
  toBusinessLocal,
  toMoneyString,
} from '@argaman/business-rules';

import type { JobActorContext } from './audit.ts';
import { BILLABLE_SOURCES, runBilling } from './billing-service.ts';
import type { BillingRunOutcome } from './billing-service.ts';
import type { Database, SqlExecutor } from './database.ts';
import { queueNotifications, recordBusinessEvent } from './events.ts';

/**
 * The automatic monthly billing run (owner approval 2026-10-01, finding 3א).
 *
 * pg_cron fires `/jobs/billing/monthly` twice on the first of the month —
 * 03:00 and 04:00 UTC — because Israel is UTC+2 in winter and UTC+3 in
 * summer, and never changes its clocks on a first. Exactly one of the two
 * reads 06:00 in Jerusalem; `monthlyBillingDue` is how the endpoint picks
 * it, and the other answers "not now" without recording a run.
 *
 * The run itself is the same `runBilling` the button calls — same guards,
 * same unique indexes, so a repeat, or the button pressed an hour later,
 * issues nothing twice. It bills the month that begins today and completes
 * the month before where a site's plan was in force and no charge was issued
 * (the completion rule, bounded to that one month).
 *
 * The owner hears about every run in the notification feed: period, count
 * and totals on success, a failure alert when the run threw. The summary
 * commits with the charges it describes; the failure alert gets its own
 * transaction, because the failed one rolled back.
 */

export const BILLING_RUN_LOCAL_HOUR = 6;

/** The first of the month, six in the morning, by the Jerusalem wall clock. */
export function monthlyBillingDue(now: Date): boolean {
  const local = toBusinessLocal(now);
  return local.day === 1 && local.hour === BILLING_RUN_LOCAL_HOUR;
}

export interface MonthlyBillingSummary extends Record<string, unknown> {
  period_start: string;
  period_end: string;
  completion_period_start: string;
  charges_issued: number;
  already_billed: number;
  problems: number;
  total_amount: string;
  total_with_vat: string;
}

async function activeOwners(sql: SqlExecutor): Promise<{ id: string }[]> {
  return sql.query<{ id: string }>(
    `select id from public.employees
      where status = 'active' and deleted_at is null and role = 'owner_admin'`,
  );
}

const OWNER_CHANNELS = ['in_app', 'push'] as const;

function totalsOf(outcome: BillingRunOutcome): { net: string; gross: string } {
  return {
    net: toMoneyString(sum(outcome.issued.map((charge) => charge.amount))),
    gross: toMoneyString(
      sum(outcome.issued.flatMap((charge) => [charge.amount, charge.vatAmount])),
    ),
  };
}

export async function runMonthlyBilling(
  database: Database,
  options: { now?: Date } = {},
): Promise<MonthlyBillingSummary> {
  const now = options.now ?? new Date();
  const today = businessDate(now);
  const period = advanceBillingPeriodFor(today);
  const completionPeriod = previousBillingPeriod(today);
  const context: JobActorContext = { requestId: randomUUID(), actor: null, now };

  const outcome = await database.transaction(async (tx) => {
    const result = await runBilling(tx, context, {
      period,
      completionPeriod,
      siteId: null,
      sources: BILLABLE_SOURCES,
    });

    // The summary the owner reads commits with the charges it describes, so
    // it can never describe a run that rolled back.
    const totals = totalsOf(result);
    const eventId = await recordBusinessEvent(tx, {
      type: 'billing_run_completed',
      relatedEntityType: 'billing_run',
      relatedEntityId: context.requestId,
      payload: {
        period_start: result.period.start,
        charges_issued: result.issued.length,
        already_billed: result.skipped,
        problems: result.problems.length,
        total_amount: totals.net,
        total_with_vat: totals.gross,
      },
    });

    const owners = await activeOwners(tx);
    const month = `${result.period.start.slice(5, 7)}/${result.period.start.slice(0, 4)}`;
    await queueNotifications(tx, {
      businessEventId: eventId,
      title: 'הרצת החיובים החודשית הסתיימה',
      body: [
        `תקופה ${month}: הופקו ${String(result.issued.length)} חיובים`,
        ` בסך ${formatForDisplay(totals.net)} לפני מע"מ (${formatForDisplay(totals.gross)} כולל מע"מ).`,
        result.skipped === 0 ? '' : ` דולגו ${String(result.skipped)} שכבר חויבו.`,
        result.problems.length === 0
          ? ''
          : ` ${String(result.problems.length)} מקורות לא חויבו וממתינים לטיפול.`,
      ].join(''),
      recipients: owners.map((employee) => ({
        type: 'employee' as const,
        id: employee.id,
        channels: OWNER_CHANNELS,
      })),
    });

    return result;
  });

  const totals = totalsOf(outcome);
  return {
    period_start: outcome.period.start,
    period_end: outcome.period.end,
    completion_period_start: completionPeriod.start,
    charges_issued: outcome.issued.length,
    already_billed: outcome.skipped,
    problems: outcome.problems.length,
    total_amount: totals.net,
    total_with_vat: totals.gross,
  };
}

/**
 * Tells the owner the run failed, in a transaction of its own: the run's
 * transaction rolled back with everything it queued, so nothing else will say
 * it. The reason stays in `job_runs` and the error report; the notification
 * says what to do.
 */
export async function notifyBillingRunFailure(
  database: Database,
  options: { now?: Date } = {},
): Promise<void> {
  const now = options.now ?? new Date();
  await database.transaction(async (tx) => {
    const eventId = await recordBusinessEvent(tx, {
      type: 'billing_run_failed',
      relatedEntityType: 'billing_run',
      relatedEntityId: randomUUID(),
      payload: { failed_at: now.toISOString() },
    });
    const owners = await activeOwners(tx);
    await queueNotifications(tx, {
      businessEventId: eventId,
      title: 'הרצת החיובים האוטומטית נכשלה',
      body: 'הרצת החיובים החודשית נעצרה בשגיאה ולא הופקו חיובים. לאחר בדיקה אפשר להריץ ידנית מהמסך הכספי — הרצה חוזרת אינה יוצרת כפילויות.',
      recipients: owners.map((employee) => ({
        type: 'employee' as const,
        id: employee.id,
        channels: OWNER_CHANNELS,
      })),
    });
  });
}
