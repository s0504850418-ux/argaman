import { billingPeriodFor, businessDate, isBillablePeriod } from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type { IsoDate, SiteId } from '@argaman/shared-types';
import { runBillingSchema } from '@argaman/shared-validation';
import type { RunBillingInput } from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { BILLABLE_SOURCES, runBilling } from '../billing-service.ts';
import type { BillingRunOutcome } from '../billing-service.ts';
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
 * tomorrow.
 *
 * Safe to run twice — which for money is not a nicety. The database holds two
 * unique indexes that make a duplicate invoice impossible, the service skips
 * what is already billed, and a rerun reports how many sources it passed over
 * so a person can see it did nothing rather than assume it.
 *
 * `owner_admin` only. Every financial row in PERMISSION_MATRIX.md is, and
 * API_CONTRACTS.md section 4 restates that office_staff is excluded from
 * finance despite their breadth elsewhere. Issuing an invoice is not a wider
 * act than reading one.
 */
export const runBillingRoute: RouteDefinition<RunBillingInput, never> = {
  method: 'POST',
  pattern: '/billing/run',
  bodySchema: runBillingSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    if (body.site_id != null) {
      // Loaded first, so a site outside the caller's reach reads as not found
      // rather than as a refusal that confirms it exists.
      await loadSite(database, body.site_id);
    }

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'charges',
      action: 'create',
      ...(body.site_id != null ? { siteId: asBranded<SiteId>(body.site_id) } : {}),
    });

    // The month now in progress, in the business timezone, unless a month was
    // named. The server's clock decides, never the caller's.
    const anchor = body.period_start ?? businessDate(context.now);
    const period = billingPeriodFor(asBranded<IsoDate>(anchor));
    const sources = body.sources ?? BILLABLE_SOURCES;

    /*
     * Never a month that has not started.
     *
     * Billing is in advance, which means the month in progress and no further:
     * a run on the first of October issues October. A period after that would
     * invoice a month whose plan version may still change under the thirty-day
     * notice, and the unique index would then refuse the corrected charge as a
     * duplicate. Earlier months stay allowed — that is a catch-up run, and it
     * bills at the terms those months started on.
     */
    if (!isBillablePeriod(period, context.now)) {
      throw new ApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        'לא ניתן להפיק חיובים לחודש שטרם התחיל.',
        { field: 'period_start' },
      );
    }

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
        siteId: body.site_id ?? null,
        sources,
      }),
    );

    return {
      status: 200,
      body: success(
        {
          period: { start: period.start, end: period.end },
          sources,
          charges_issued: outcome.issued.length,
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
        },
        meta,
      ),
    };
  },
};

export const billingRoutes = [runBillingRoute];
