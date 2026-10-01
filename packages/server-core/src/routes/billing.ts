import {
  advanceBillingPeriodFor,
  billingPeriodFor,
  businessDate,
  isBillablePeriod,
  previousBillingPeriod,
  sum,
  toMoneyString,
} from '@argaman/business-rules';
import type { BillingPeriod } from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type { IsoDate, RequestContext, SiteId } from '@argaman/shared-types';
import { previewBillingQuerySchema, runBillingSchema } from '@argaman/shared-validation';
import type { PreviewBillingQuery, RunBillingInput } from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { BILLABLE_SOURCES, runBilling } from '../billing-service.ts';
import type { BillingRunOutcome } from '../billing-service.ts';
import type { Database } from '../database.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { loadSite } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The billing run.
 *
 * A scheduled job with an endpoint in front of it, the same shape as the visit
 * generator: something has to move the month along, and the office also needs
 * to be able to say "run it now" after a correction rather than wait for
 * tomorrow. Since 2026-10-01 the schedule exists (billing-monthly-job.ts, the
 * owner's finding 3): the first of the month at 06:00 Jerusalem calls the same
 * `runBilling` this endpoint calls.
 *
 * Safe to run twice — which for money is not a nicety. The database holds two
 * unique indexes that make a duplicate invoice impossible, the service skips
 * what is already billed, and a rerun reports how many sources it passed over
 * so a person can see it did nothing rather than assume it.
 *
 * `owner_admin` only. Every financial row in PERMISSION_MATRIX.md is, and
 * API_CONTRACTS.md section 4 restates that office_staff is excluded from
 * finance despite their breadth elsewhere. Issuing an invoice is not a wider
 * act than reading one — and previewing one is gated exactly like issuing it,
 * because the preview prices the same charges.
 */

/**
 * What one run may touch: the anchor month, and — only when the server clock
 * chose the anchor — the month before it, under the owner's completion rule
 * (2026-10-01, finding 3א). Shared by the run and its read-only preview, so
 * the numbers a dialog shows and the charges a confirmed run issues cannot
 * come from two different windows.
 */
async function resolveRunWindow(
  database: Database,
  context: RequestContext,
  input: { siteId?: string | null | undefined; periodStart?: string | null | undefined },
): Promise<{ period: BillingPeriod; completionPeriod: BillingPeriod | null }> {
  if (input.siteId != null) {
    // Loaded first, so a site outside the caller's reach reads as not found
    // rather than as a refusal that confirms it exists.
    await loadSite(database, input.siteId);
  }

  assertAuthorized({
    actor: context.actor,
    tenant: context.tenant,
    resource: 'charges',
    action: 'create',
    ...(input.siteId != null ? { siteId: asBranded<SiteId>(input.siteId) } : {}),
  });

  // The month now in progress, in the business timezone, unless a month was
  // named. The server's clock decides, never the caller's.
  const today = businessDate(context.now);
  const anchor = input.periodStart ?? today;
  const period = billingPeriodFor(asBranded<IsoDate>(anchor));

  /*
   * Never a month that has not started.
   *
   * Billing is in advance, which means the month in progress and no further:
   * a run on the first of October issues October. A period after that would
   * invoice a month whose plan version may still change under the thirty-day
   * notice, and the unique index would then refuse the corrected charge as a
   * duplicate.
   */
  if (!isBillablePeriod(period, context.now)) {
    throw new ApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      'לא ניתן להפיק חיובים לחודש שטרם התחיל.',
      { field: 'period_start' },
    );
  }

  /*
   * And never further back than the month before the one in progress: the
   * owner bounded completion to the current and previous calendar months
   * (finding 3א). A hole older than that is a bookkeeping question for a
   * person, not a catch-up run.
   */
  const previous = previousBillingPeriod(today);
  if (period.start < previous.start) {
    throw new ApiError(
      API_ERROR_CODES.VALIDATION_FAILED,
      'ניתן להפיק חיובים לחודש הנוכחי ולחודש הקודם בלבד.',
      { field: 'period_start' },
    );
  }

  // A run anchored by the clock moves the month along, so it also completes
  // the month before. A run for a named month bills that month and nothing
  // else — the precise tool stays precise, and the frozen rerun behaviour of
  // a named month does not change under it.
  const completionPeriod =
    input.periodStart == null && period.start === advanceBillingPeriodFor(today).start
      ? previous
      : null;

  return { period, completionPeriod };
}

function serialiseRunOutcome(
  outcome: BillingRunOutcome,
  sources: readonly string[],
  completionPeriod: BillingPeriod | null,
): Record<string, unknown> {
  return {
    period: { start: outcome.period.start, end: outcome.period.end },
    // The month this run was also allowed to complete, when it was anchored
    // by the server clock (the owner's completion rule, finding 3א).
    completion_period:
      completionPeriod === null
        ? null
        : { start: completionPeriod.start, end: completionPeriod.end },
    sources,
    charges_issued: outcome.issued.length,
    // What the issued charges add up to, computed here so no screen adds
    // money up (finding 14: the dialog and the closing message both show it).
    total_amount: toMoneyString(sum(outcome.issued.map((charge) => charge.amount))),
    total_with_vat: toMoneyString(
      sum(outcome.issued.flatMap((charge) => [charge.amount, charge.vatAmount])),
    ),
    already_billed: outcome.skipped,
    // What `already_billed` counts, one by one: the source, and the
    // charge already standing for it at the amount it was issued at.
    // A rerun after a plan change shows the month billed at the terms
    // it started on (DECISIONS.md section 2), not a silent nothing.
    skipped: outcome.skippedSources.map((source) => ({
      charge_type: source.chargeType,
      site_id: source.siteId,
      source_id: source.sourceId,
      existing_charge_id: source.existingChargeId,
      existing_amount: source.existingAmount,
    })),
    issued: outcome.issued.map((charge) => ({
      charge_id: charge.chargeId,
      site_id: charge.siteId,
      charge_type: charge.chargeType,
      source_id: charge.sourceId,
      amount: charge.amount,
      vat_amount: charge.vatAmount,
      // True on an SOS charge whose technician arrived from the fourth
      // hour: this charge is waiting on an owner_admin credit-note
      // decision. Never an amount.
      compensation_due: charge.compensationDue,
    })),
    // Never silent: a source that could not be billed is reported with
    // its reason rather than dropped from the count.
    problems: outcome.problems.map((problem) => ({
      charge_type: problem.chargeType,
      source_id: problem.sourceId,
      reason: problem.reason,
    })),
  };
}

export const runBillingRoute: RouteDefinition<RunBillingInput, never> = {
  method: 'POST',
  pattern: '/billing/run',
  bodySchema: runBillingSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    const { period, completionPeriod } = await resolveRunWindow(database, context, {
      siteId: body.site_id,
      periodStart: body.period_start,
    });
    const sources = body.sources ?? BILLABLE_SOURCES;

    /*
     * One transaction for the whole run rather than one per site.
     *
     * The opposite of the visit generator, and deliberately: a half-finished
     * month of invoices is a reconciliation problem, whereas a half-finished
     * month of visits is just a schedule to regenerate. If any site cannot be
     * billed, nobody is billed and the run is repeated after the cause is
     * fixed — the unique indexes make that repetition free.
     */
    const outcome: BillingRunOutcome = await database.transaction((tx) =>
      runBilling(tx, context, {
        period,
        completionPeriod,
        siteId: body.site_id ?? null,
        sources,
      }),
    );

    return {
      status: 200,
      body: success(serialiseRunOutcome(outcome, sources, completionPeriod), meta),
    };
  },
};

/**
 * Thrown inside the preview's transaction so nothing it wrote survives.
 *
 * The dry run IS the run, rolled back — the only guarantee that the numbers
 * the confirm dialog shows are the numbers the confirmed run then issues
 * (owner approval, finding 14). A reimplementation that merely resembled
 * `runBilling` would drift the first time either changed.
 */
class PreviewComplete extends Error {
  constructor(public readonly outcome: BillingRunOutcome) {
    super('billing preview rolled back');
  }
}

export const previewBillingRoute: RouteDefinition<never, PreviewBillingQuery> = {
  method: 'GET',
  pattern: '/billing/preview',
  querySchema: previewBillingQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    const { period, completionPeriod } = await resolveRunWindow(database, context, {
      siteId: query.site_id,
      periodStart: query.period_start,
    });

    let outcome: BillingRunOutcome | null = null;
    try {
      await database.transaction(async (tx) => {
        throw new PreviewComplete(
          await runBilling(tx, context, {
            period,
            completionPeriod,
            siteId: query.site_id ?? null,
            sources: BILLABLE_SOURCES,
          }),
        );
      });
    } catch (error) {
      if (!(error instanceof PreviewComplete)) throw error;
      outcome = error.outcome;
    }
    if (outcome === null) {
      // The sentinel always throws; reaching this line means the transaction
      // wrapper swallowed it, which no driver here does.
      throw new ApiError(API_ERROR_CODES.INTERNAL_ERROR, 'אירעה שגיאה. נסו שוב מאוחר יותר.');
    }

    return {
      status: 200,
      body: success(
        { preview: true, ...serialiseRunOutcome(outcome, BILLABLE_SOURCES, completionPeriod) },
        meta,
      ),
    };
  },
};

export const billingRoutes = [runBillingRoute, previewBillingRoute];
