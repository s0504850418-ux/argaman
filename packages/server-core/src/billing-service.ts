import {
  buildChargeSnapshot,
  businessDate,
  chargeAmountsFor,
  computeChargeDueDate,
  isBillableAmount,
  prorateMonthlyPrice,
  proratedFirstPeriod,
  describeSosDuration,
  sosBillableDuration,
  sosCallOutPrice,
  sosRateFor,
} from '@argaman/business-rules';
import type { BillingPeriod } from '@argaman/business-rules';
import { asBranded } from '@argaman/shared-types';
import type {
  ChargeType,
  IsoDate,
  MoneyString,
  RequestContext,
  SiteId,
} from '@argaman/shared-types';

import { AUDIT_ACTIONS, writeAuditEntry } from './audit.ts';
import type { JobActorContext } from './audit.ts';
import { loadContractTerms } from './contract-terms.ts';
import { paymentTermsForCharge } from './customer-payment-terms.ts';
import type { SqlExecutor } from './database.ts';
import { recordBusinessEvent } from './events.ts';
import { inEffectOnSql } from './versions-sql.ts';

/**
 * Issuing charges from the work that has already happened.
 *
 * Four things make this file what it is, and none of them is negotiable:
 *
 *   * **It is replayable.** Doc 2 section 11 requires a critical job to be safe
 *     to run twice. Every source query excludes what is already billed, and the
 *     two unique indexes added alongside this file make a race impossible
 *     rather than merely unlikely.
 *   * **It never re-derives a price.** Each charge freezes the plan terms,
 *     the amount, the VAT and its own source at the moment it is issued
 *     (Doc 2 section 8), so a price change next month cannot alter an invoice
 *     already sent.
 *   * **It bills a run in one transaction.** A half-finished month of
 *     invoices is a reconciliation problem, so if any site cannot be billed
 *     nobody is, and the run is repeated once the cause is fixed — the unique
 *     indexes make that repetition free. The route owns the boundary.
 *   * **It invents no prices.** An overage is worth what the customer
 *     approved; a quote is worth what was agreed; a month is worth the plan in
 *     force; an emergency is worth the confirmed rate applied to the time the
 *     technician was on site. Where a rule is missing, this file issues no
 *     charge and reports why — see the note on SOS below.
 *
 * The month it bills is the month in progress: **billing is in advance**, so a
 * run on the first of October issues October's subscription charges against
 * the plan version in force on the first of October. `advanceBillingPeriodFor`
 * in @argaman/business-rules names that decision.
 */

/*
 * SOS calls (DECISIONS.md section 32 as amended 2026-09-27): one rate for the
 * whole call — the call-out fee, which covers the first hour, and the rate of
 * every hour after it, by the second. The rate is the site's contract terms'
 * agreed rate in force when the call was opened, and only when they set none,
 * the plan version's rate in force then. The time runs from arrival to
 * departure (section 39); closing is administrative and never billed.
 *
 * A call with no rate is reported rather than priced: terms nobody has filled
 * in, not a free call. A call closed without a departure is not billed on its
 * own; it waits for management, and the run says so.
 */

/**
 * SQL, for a query that names the call `s`: whether the call has a live
 * charge — the last of its chain (not replaced by another) and not fully
 * offset by credits. A call with only fully credited charges may be billed
 * again, by a charge that names the one it replaces (section 39).
 */
export const SOS_LIVE_CHARGE_EXISTS_SQL = `exists (
  select 1 from public.charges c
   where c.charge_type = 'sos' and c.source_id = s.id
     and not exists (select 1 from public.charges r where r.replaces_charge_id = c.id)
     and coalesce((select sum(cn.amount) from public.credit_notes cn where cn.related_charge_id = c.id), 0)
         < c.amount + c.vat_amount
)`;

/**
 * Who a billing pass runs as: a person's request, or the scheduled monthly
 * run, which acts as the platform and audits with no actor (audit.ts,
 * JobActorContext).
 */
export type BillingContext = RequestContext | JobActorContext;

export interface ChargeIssued {
  chargeId: string;
  siteId: string;
  chargeType: ChargeType;
  sourceId: string;
  amount: MoneyString;
  vatAmount: MoneyString;
  /**
   * The late-arrival flag, carried from the SOS request onto its charge.
   *
   * STATE_MACHINES.md section 3 puts the flag "on the eventual charges
   * record", and this is that record. It marks the charge for an owner_admin
   * credit-note decision; it never prices one. False on every other source.
   */
  compensationDue: boolean;
}

/**
 * A source this run found already billed, and the charge that billed it.
 *
 * The existing charge's amount is reported as it stands, so a rerun after a
 * plan change shows the month was already issued — at the terms it started
 * on — rather than leaving anyone to wonder why the new price did not bill.
 */
export interface SkippedSource {
  chargeType: ChargeType;
  siteId: string;
  /** What this run would have billed from: for a month, the plan version in force now. */
  sourceId: string;
  existingChargeId: string | null;
  existingAmount: MoneyString | null;
}

export interface BillingRunOutcome {
  period: BillingPeriod;
  issued: ChargeIssued[];
  /** Sources that were already billed. Reported so a rerun is visibly a no-op. */
  skipped: number;
  /** The same sources, one by one, with the charge already standing for each. */
  skippedSources: SkippedSource[];
  /** Sources that could not be billed, with the reason. Never silent. */
  problems: { chargeType: ChargeType; sourceId: string; reason: string }[];
}

/**
 * Counts a source the unique indexes turned away, and names the charge that
 * already stands for it.
 *
 * Read after the refused insert, so when two runs raced the charge found is
 * the one the other run committed: `on conflict do nothing` waits for it.
 * A month is found by its calendar month, the key of
 * `charges_one_plan_charge_per_month`; a one-off source by itself, the live
 * end of its chain.
 */
async function recordSkip(
  sql: SqlExecutor,
  outcome: BillingRunOutcome,
  input: { chargeType: ChargeType; siteId: string; sourceId: string; period: BillingPeriod | null },
): Promise<void> {
  const rows =
    input.chargeType === 'plan_monthly' && input.period !== null
      ? await sql.query<{ id: string; amount: string }>(
          `select id, amount::text as amount from public.charges
            where charge_type = 'plan_monthly' and site_id = $1
              and date_trunc('month', billing_period_start::timestamp) = $2::date::timestamp
            order by created_at limit 1`,
          [input.siteId, input.period.start],
        )
      : await sql.query<{ id: string; amount: string }>(
          `select c.id, c.amount::text as amount from public.charges c
            where c.charge_type = $1::public.charge_type and c.source_id = $2
              and not exists (select 1 from public.charges r where r.replaces_charge_id = c.id)
            order by c.created_at desc limit 1`,
          [input.chargeType, input.sourceId],
        );
  const existing = rows[0];
  outcome.skipped += 1;
  outcome.skippedSources.push({
    chargeType: input.chargeType,
    siteId: input.siteId,
    sourceId: input.sourceId,
    existingChargeId: existing?.id ?? null,
    existingAmount: existing === undefined ? null : asBranded<MoneyString>(existing.amount),
  });
}

interface PlanVersionRow {
  id: string;
  site_id: string;
  plan_type: string;
  visits_per_month: number;
  hours_per_visit: string;
  monthly_price: string;
  min_visits_guaranteed: number | null;
  discount_notes: string | null;
  /** Null when this package has no SOS terms set. Not a free call-out. */
  sos_hourly_rate: string | null;
  valid_from: IsoDate;
}

/**
 * The plan version in force on a business date, or null when the site had none
 * then — the one rule, through its SQL shape (`versions-sql.ts`). Every
 * charge asks by its own business date: a month by its first day, a call by
 * the day it was opened, an overage by the day it was reviewed.
 */
async function planInForce(
  sql: SqlExecutor,
  siteId: string,
  onDate: IsoDate,
): Promise<PlanVersionRow | null> {
  const rows = await sql.query<PlanVersionRow>(
    `select id, site_id, plan_type::text as plan_type, visits_per_month,
            hours_per_visit::text as hours_per_visit, monthly_price::text as monthly_price,
            min_visits_guaranteed, discount_notes,
            sos_hourly_rate::text as sos_hourly_rate, valid_from
       from public.site_plans p
      where p.site_id = $1 and ${inEffectOnSql('p', '$2::date')}`,
    [siteId, onDate],
  );
  return rows[0] ?? null;
}

function snapshotPlan(plan: PlanVersionRow | null): {
  plan_type: string;
  visits_per_month: number;
  hours_per_visit: string;
  monthly_price: MoneyString;
  min_visits_guaranteed: number | null;
  valid_from: IsoDate;
  discount_notes: string | null;
  sos_hourly_rate: MoneyString | null;
} | null {
  if (plan === null) return null;
  return {
    plan_type: plan.plan_type,
    visits_per_month: plan.visits_per_month,
    hours_per_visit: plan.hours_per_visit,
    monthly_price: asBranded<MoneyString>(plan.monthly_price),
    min_visits_guaranteed: plan.min_visits_guaranteed,
    valid_from: plan.valid_from,
    discount_notes: plan.discount_notes,
    // Frozen with the rest of the terms, so an SOS invoice can be explained a
    // year later without re-reading a package that has since changed.
    sos_hourly_rate:
      plan.sos_hourly_rate === null ? null : asBranded<MoneyString>(plan.sos_hourly_rate),
  };
}

interface InsertChargeInput {
  siteId: string;
  chargeType: ChargeType;
  sourceId: string;
  netAmount: MoneyString;
  description: string;
  plan: PlanVersionRow | null;
  period: BillingPeriod | null;
  /** The SOS late-arrival flag. Only an SOS charge carries one. */
  compensationDue?: boolean;
  /** Frozen with the source: what explains the price (an SOS call's rate and its origin). */
  details?: Record<string, unknown>;
  /** The fully credited charge this one corrects (DECISIONS.md section 39). */
  replacesChargeId?: string | null;
}

/**
 * Writes one charge, with its audit entry and its event, in the caller's
 * transaction.
 *
 * Returns null when the charge already exists. The unique-violation path is
 * not an error here: two runs racing for the same source is exactly the
 * situation the indexes exist to resolve, and the loser has nothing to report
 * beyond "already billed".
 */
async function insertCharge(
  sql: SqlExecutor,
  context: BillingContext,
  input: InsertChargeInput,
): Promise<ChargeIssued | null> {
  const amounts = chargeAmountsFor(input.netAmount);
  const snapshot = buildChargeSnapshot({
    plan: snapshotPlan(input.plan),
    source: {
      type: input.chargeType,
      id: input.sourceId,
      description: input.description,
      ...(input.compensationDue === undefined ? {} : { compensation_due: input.compensationDue }),
      ...(input.details === undefined ? {} : { details: input.details }),
    },
    amounts,
    period: input.period,
    replacesChargeId: input.replacesChargeId ?? null,
  });

  // Frozen at issue time, exactly like plan_snapshot above: a later change to
  // the customer's payment terms must never rewrite an already-issued
  // charge's due date (owner instruction, 2026-09-27, "תנאי תשלום לפי חוזה").
  const paymentTerms = await paymentTermsForCharge(sql, input.siteId, context.now);
  const dueDate = computeChargeDueDate(paymentTerms.issueDate, paymentTerms.terms);
  const paymentTermsSnapshot = { source: paymentTerms.source, ...paymentTerms.terms };

  const rows = await sql.query<{ id: string }>(
    `insert into public.charges
       (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, description,
        billing_period_start, billing_period_end, replaces_charge_id, due_date, payment_terms_snapshot)
     values ($1, $2::public.charge_type, $3, $4::numeric, $5::numeric, $6::jsonb, $7,
             $8::date, $9::date, $10, $11::date, $12::jsonb)
     on conflict do nothing
     returning id`,
    [
      input.siteId,
      input.chargeType,
      input.sourceId,
      amounts.amount,
      amounts.vatAmount,
      JSON.stringify(snapshot),
      input.description,
      input.period?.start ?? null,
      input.period?.end ?? null,
      input.replacesChargeId ?? null,
      dueDate,
      JSON.stringify(paymentTermsSnapshot),
    ],
  );

  const charge = rows[0];
  if (charge === undefined) return null;

  await writeAuditEntry(sql, context, {
    action: AUDIT_ACTIONS.CHARGE_CREATED,
    entityType: 'charges',
    entityId: charge.id,
    siteId: asBranded<SiteId>(input.siteId),
    newValue: {
      charge_type: input.chargeType,
      source_id: input.sourceId,
      amount: amounts.amount,
      vat_amount: amounts.vatAmount,
      ...(input.replacesChargeId == null ? {} : { replaces_charge_id: input.replacesChargeId }),
    },
  });

  await recordBusinessEvent(sql, {
    type: 'charge_created',
    relatedEntityType: 'charges',
    relatedEntityId: charge.id,
    siteId: asBranded<SiteId>(input.siteId),
    payload: {
      charge_type: input.chargeType,
      amount: amounts.amount,
      vat_amount: amounts.vatAmount,
    },
  });

  return {
    chargeId: charge.id,
    siteId: input.siteId,
    chargeType: input.chargeType,
    sourceId: input.sourceId,
    amount: amounts.amount,
    vatAmount: amounts.vatAmount,
    compensationDue: input.compensationDue ?? false,
  };
}

/**
 * The monthly subscription charges of one calendar month.
 *
 * One per site per month, at the plan version in force on the first day of the
 * period. A site that changes plan mid-month is billed once, at the terms it
 * started the month on — no document defines proration for a plan change, and
 * the thirty-day notice means the office chooses the date the new terms begin.
 *
 * The one exception is a site's very FIRST plan (owner approval, 2026-10-01,
 * finding 3ב): starting mid-month, its first month is billed pro rata from
 * the start day to the month's end — `prorateMonthlyPrice`, the days
 * inclusive of the start day — as a charge whose period begins on the plan's
 * first day, never before it. A later version starting mid-month never takes
 * this path, because an earlier one is in force on the first.
 *
 * In completion mode — the month before the one a run is anchored to, the
 * owner's completion rule — a site whose month already carries a plan charge
 * is passed over silently rather than counted "already billed": completing
 * fills a hole, and most months have none to fill.
 */
async function billPlans(
  sql: SqlExecutor,
  context: BillingContext,
  period: BillingPeriod,
  siteFilter: string | null,
  outcome: BillingRunOutcome,
  options: { completion: boolean } = { completion: false },
): Promise<void> {
  const sites = await sql.query<{ id: string }>(
    `select s.id
       from public.sites s
      where s.deleted_at is null
        and s.status = 'active'
        and ($1::uuid is null or s.id = $1::uuid)
      order by s.id`,
    [siteFilter],
  );

  for (const site of sites) {
    if (options.completion) {
      const billed = await sql.query<{ billed: boolean }>(
        `select exists (
           select 1 from public.charges c
            where c.charge_type = 'plan_monthly' and c.site_id = $1
              and date_trunc('month', c.billing_period_start::timestamp) = $2::date::timestamp
         ) as billed`,
        [site.id, period.start],
      );
      if (billed[0]?.billed === true) continue;
    }

    const plan = await planInForce(sql, site.id, period.start);
    if (plan !== null) {
      if (!isBillableAmount(plan.monthly_price)) {
        // A frozen plan may legitimately be worth nothing. Nothing to invoice,
        // and an invoice for zero is noise a customer has to read.
        continue;
      }

      const issued = await insertCharge(sql, context, {
        siteId: site.id,
        chargeType: 'plan_monthly',
        sourceId: plan.id,
        netAmount: asBranded<MoneyString>(plan.monthly_price),
        description: `מנוי חודשי ${period.start.slice(0, 7)}`,
        plan,
        period,
      });

      if (issued === null) {
        await recordSkip(sql, outcome, {
          chargeType: 'plan_monthly',
          siteId: site.id,
          sourceId: plan.id,
          period,
        });
      } else outcome.issued.push(issued);
      continue;
    }

    // Nothing in force on the first. The only billable thing left in this
    // month is the first month of the site's first plan ever, pro rata from
    // its start day (finding 3ב) — so ask when that first plan began, and
    // whether it began inside this month.
    const firstRows = await sql.query<{ valid_from: string | null }>(
      `select min(valid_from)::text as valid_from from public.site_plans p where p.site_id = $1`,
      [site.id],
    );
    const firstStart = firstRows[0]?.valid_from ?? null;
    if (firstStart === null || firstStart <= period.start || firstStart > period.end) continue;

    const firstPlan = await planInForce(sql, site.id, asBranded<IsoDate>(firstStart));
    if (firstPlan === null) continue;

    const prorated = proratedFirstPeriod(asBranded<IsoDate>(firstStart));
    const netAmount = prorateMonthlyPrice(firstPlan.monthly_price, asBranded<IsoDate>(firstStart));
    if (!isBillableAmount(netAmount)) continue;

    const issued = await insertCharge(sql, context, {
      siteId: site.id,
      chargeType: 'plan_monthly',
      sourceId: firstPlan.id,
      netAmount,
      description: `מנוי חודשי ${period.start.slice(0, 7)} — חיוב יחסי מ-${firstStart} (${String(prorated.days)} מתוך ${String(prorated.daysInMonth)} ימים)`,
      plan: firstPlan,
      period: { start: prorated.start, end: prorated.end },
      // What explains the figure, frozen with it: the full monthly price and
      // the day count the ratio was built from.
      details: {
        prorated: true,
        monthly_price: firstPlan.monthly_price,
        days_billed: prorated.days,
        days_in_month: prorated.daysInMonth,
      },
    });

    if (issued === null) {
      await recordSkip(sql, outcome, {
        chargeType: 'plan_monthly',
        siteId: site.id,
        sourceId: firstPlan.id,
        period,
      });
    } else outcome.issued.push(issued);
  }
}

/**
 * Approved overages.
 *
 * Only `management_reviewed` ones. STATE_MACHINES.md section 4 makes that the
 * last gate before an overage may become a charge, and the database enforces
 * it too — this query is the third place the same rule appears, and
 * deliberately so: it is what keeps an unreviewed overage out of a customer's
 * invoice rather than merely out of a transaction.
 */
async function billOverages(
  sql: SqlExecutor,
  context: BillingContext,
  siteFilter: string | null,
  outcome: BillingRunOutcome,
): Promise<void> {
  const overages = await sql.query<{
    id: string;
    site_id: string;
    estimated_extra_cost: string;
    reason: string;
    tolerance_applied: boolean;
    management_reviewed_at: Date | null;
  }>(
    `select o.id, o.site_id, o.estimated_extra_cost::text as estimated_extra_cost, o.reason,
            o.tolerance_applied, o.management_reviewed_at
       from public.time_overages o
      where o.status = 'management_reviewed'
        and ($1::uuid is null or o.site_id = $1::uuid)
        and not exists (
          select 1 from public.charges c
           where c.charge_type = 'overage' and c.source_id = o.id
        )
      order by o.created_at`,
    [siteFilter],
  );

  for (const overage of overages) {
    if (overage.tolerance_applied || !isBillableAmount(overage.estimated_extra_cost)) {
      // Inside the twenty-minute tolerance nothing is billable. The record
      // exists so the pattern stays visible, not so it can be charged for.
      continue;
    }

    // The business date, not the UTC one: an overage reviewed just after
    // midnight in Israel is still the previous day in UTC, and would resolve
    // the plan version of the wrong day.
    const plan = await planInForce(
      sql,
      overage.site_id,
      businessDate(overage.management_reviewed_at ?? context.now),
    );

    const issued = await insertCharge(sql, context, {
      siteId: overage.site_id,
      chargeType: 'overage',
      sourceId: overage.id,
      netAmount: asBranded<MoneyString>(overage.estimated_extra_cost),
      description: `חריגת זמן: ${overage.reason}`,
      plan,
      period: null,
    });

    if (issued === null) {
      await recordSkip(sql, outcome, {
        chargeType: 'overage',
        siteId: overage.site_id,
        sourceId: overage.id,
        period: null,
      });
    } else outcome.issued.push(issued);
  }
}

/**
 * Accepted quotes.
 *
 * The deal is closed outside the system and recorded here, so what is billed
 * is `agreed_price` — the figure a person actually agreed — and never anything
 * this system worked out. A non-standard price additionally required
 * management approval before it could be recorded as accepted, which the
 * schema enforces; by the time it reaches here that has already happened.
 */
async function billQuotes(
  sql: SqlExecutor,
  context: BillingContext,
  siteFilter: string | null,
  outcome: BillingRunOutcome,
): Promise<void> {
  const quotes = await sql.query<{
    id: string;
    site_id: string;
    agreed_price: string | null;
    description: string;
    closed_at: Date | null;
  }>(
    `select q.id, q.site_id, q.agreed_price::text as agreed_price, q.description, q.closed_at
       from public.quotes q
      where q.outcome = 'accepted'
        and q.deleted_at is null
        -- A quote raised against a CRM lead has no site until the lead is
        -- converted, and charges.site_id cannot be null. Such a quote is
        -- skipped rather than reported as a problem: there is nobody to
        -- invoice yet, which is a stage of the sale rather than a fault.
        -- Conversion attaches the site, and the next run bills it.
        and q.site_id is not null
        and ($1::uuid is null or q.site_id = $1::uuid)
        and not exists (
          select 1 from public.charges c
           where c.charge_type = 'quote_work' and c.source_id = q.id
        )
      order by q.created_at`,
    [siteFilter],
  );

  for (const quote of quotes) {
    if (quote.agreed_price === null) {
      // The schema requires a price on an accepted quote, so reaching this is
      // a data problem rather than a business case. Reported, never guessed at.
      outcome.problems.push({
        chargeType: 'quote_work',
        sourceId: quote.id,
        reason: 'הצעת מחיר שאושרה ללא מחיר מוסכם.',
      });
      continue;
    }

    if (!isBillableAmount(quote.agreed_price)) continue;

    const plan = await planInForce(
      sql,
      quote.site_id,
      businessDate(quote.closed_at ?? context.now),
    );

    const issued = await insertCharge(sql, context, {
      siteId: quote.site_id,
      chargeType: 'quote_work',
      sourceId: quote.id,
      netAmount: asBranded<MoneyString>(quote.agreed_price),
      description: `עבודה לפי הצעת מחיר: ${quote.description}`,
      plan,
      period: null,
    });

    if (issued === null) {
      await recordSkip(sql, outcome, {
        chargeType: 'quote_work',
        siteId: quote.site_id,
        sourceId: quote.id,
        period: null,
      });
    } else outcome.issued.push(issued);
  }
}

interface SosCallForBilling {
  id: string;
  site_id: string;
  status: string;
  requested_at: Date;
  technician_arrived_at: Date | null;
  technician_departed_at: Date | null;
  departure_source: 'technician' | 'management' | null;
  resolved_at: Date | null;
  compensation_due: boolean;
  contract_terms_id: string | null;
  billing_waived_at: Date | null;
  test_mode: boolean;
}

const SOS_CALL_COLUMNS = `s.id, s.site_id, s.status::text as status, s.requested_at,
        s.technician_arrived_at, s.technician_departed_at, s.departure_source, s.resolved_at,
        s.compensation_due, s.contract_terms_id, s.billing_waived_at, s.test_mode`;

export type IssueSosChargeResult =
  | { ok: true; issued: ChargeIssued; replacesChargeId: string | null }
  | { ok: false; reason: string; alreadyBilled?: boolean; nothingToBill?: boolean };

/**
 * Prices and issues the charge for one resolved emergency call.
 *
 * The one SOS pricing path: the billing run uses it, and so does management's
 * decision on a call closed without a departure (DECISIONS.md section 39).
 *
 *   * the time is arrival to departure — never to the closing of the call;
 *   * the rate is `sosRateFor`: the contract terms the call was opened under
 *     (`sos_requests.contract_terms_id`, a snapshot), and only when they set
 *     no rate, the plan version in force on the day it was opened;
 *   * a call whose earlier charges were all fully credited is billed by a
 *     charge that names the one it replaces; a call with a live charge is not
 *     billed again.
 */
export async function issueSosCharge(
  sql: SqlExecutor,
  context: BillingContext,
  sosId: string,
): Promise<IssueSosChargeResult> {
  const rows = await sql.query<SosCallForBilling>(
    `select ${SOS_CALL_COLUMNS} from public.sos_requests s where s.id = $1 and s.deleted_at is null`,
    [sosId],
  );
  const call = rows[0];
  if (call === undefined) return { ok: false, reason: 'קריאת החירום לא נמצאה.' };
  if (call.status !== 'resolved') {
    return {
      ok: false,
      reason: 'רק קריאה שטופלה מחויבת. קריאה שנסגרה ללא ביצוע אינה מחויבת לעולם.',
    };
  }
  if (call.billing_waived_at !== null) {
    return { ok: false, reason: 'ההנהלה החליטה שהקריאה אינה מחויבת.' };
  }
  if (call.test_mode) {
    // Owner decision, night round 2026-09-28: a test call never creates a
    // charge — not from the billing run, not from management's decision on a
    // call closed without a departure. Both call this one function, so the
    // refusal here covers both without a second check anywhere else.
    return { ok: false, reason: 'קריאת בדיקה אינה מחויבת לעולם.', nothingToBill: true };
  }
  if (call.technician_arrived_at === null) {
    return {
      ok: false,
      reason: 'לא נרשמה הגעה לקריאת החירום, ולכן לא ניתן לחשב את החיוב.',
    };
  }

  const duration = sosBillableDuration({
    arrivedAt: call.technician_arrived_at,
    departedAt: call.technician_departed_at,
  });
  if (duration === null) {
    return {
      ok: false,
      reason:
        'הקריאה נסגרה בלי חתימת יציאה, ולכן אינה מחויבת לבד. היא ממתינה להחלטת הנהלה עם הזמנים שנרשמו.',
    };
  }

  /*
   * The terms as they stood **when the call was opened**: the contract version
   * the call recorded, and the plan version in force on that business day. A
   * change of either afterwards does not reprice it, and a catch-up run months
   * later reaches the same figure.
   */
  const plan = await planInForce(sql, call.site_id, businessDate(call.requested_at));
  const terms = await loadContractTerms(sql, call.contract_terms_id);
  // The order the owner decided: the contract's agreed rate, then the plan's.
  const rate = sosRateFor({
    contractRate: terms?.agreed_sos_rate ?? null,
    planRate: plan?.sos_hourly_rate ?? null,
  });

  const price = sosCallOutPrice({ durationMs: duration, rate: rate?.rate ?? null });
  if (!price.ok) return { ok: false, reason: price.message };
  if (!isBillableAmount(price.amount)) {
    // A contract may legitimately include emergency calls at no charge.
    return { ok: false, reason: 'סכום החיוב הוא אפס; לא הופק חיוב.', nothingToBill: true };
  }

  const chain = await sql.query<{ id: string; fully_credited: boolean }>(
    `select c.id,
            coalesce((select sum(cn.amount) from public.credit_notes cn where cn.related_charge_id = c.id), 0)
              >= c.amount + c.vat_amount as fully_credited
       from public.charges c
      where c.charge_type = 'sos' and c.source_id = $1
        and not exists (select 1 from public.charges r where r.replaces_charge_id = c.id)
      order by c.created_at desc
      limit 1`,
    [call.id],
  );
  const previous = chain[0];
  if (previous !== undefined && !previous.fully_credited) {
    return { ok: false, reason: 'לקריאה כבר קיים חיוב.', alreadyBilled: true };
  }
  const replacesChargeId = previous?.id ?? null;

  const sourceLabel = rate!.source === 'contract' ? 'לפי תנאי החוזה של הסניף' : 'לפי המסלול';
  const description = [
    `קריאת חירום — ${describeSosDuration(price.durationMs)} מהגעה ליציאה`,
    `: תעריף ${price.rate} ${sourceLabel}, כולל שעה ראשונה`,
    price.extraMs === 0
      ? ''
      : `, ועוד ${describeSosDuration(price.extraMs)} × ${price.rate} לשעה = ${price.extraAmount}`,
    call.departure_source === 'management' ? '. מועד היציאה נקבע בהחלטת הנהלה' : '',
    replacesChargeId === null ? '' : '. מחליף חיוב קודם שזוכה במלואו',
  ].join('');

  const issued = await insertCharge(sql, context, {
    siteId: call.site_id,
    chargeType: 'sos',
    sourceId: call.id,
    netAmount: price.amount,
    description,
    plan,
    period: null,
    // The late-arrival flag travels with the charge it flags: a flag, never a
    // discount (ERD.md section 8).
    compensationDue: call.compensation_due,
    details: {
      rate: price.rate,
      rate_source: rate!.source,
      contract_terms_id: terms?.id ?? null,
      duration_ms: price.durationMs,
      extra_ms: price.extraMs,
      extra_amount: price.extraAmount,
      arrived_at: call.technician_arrived_at.toISOString(),
      departed_at: call.technician_departed_at!.toISOString(),
      departure_source: call.departure_source,
    },
    replacesChargeId,
  });

  if (issued === null) return { ok: false, reason: 'לקריאה כבר קיים חיוב.', alreadyBilled: true };
  return { ok: true, issued, replacesChargeId };
}

/**
 * Resolved emergency calls not yet billed.
 *
 * Each is priced by `issueSosCharge`. What cannot be billed is reported with
 * its reason: a call with no arrival, a call with no rate, and a call closed
 * without a departure, which waits for management (DECISIONS.md section 39).
 * A call management decided not to bill is skipped, decided. A late arrival
 * is not discounted here — compensation is a credit note decided per incident
 * by `owner_admin` (ERD.md section 8).
 */
async function billSosCallOuts(
  sql: SqlExecutor,
  context: BillingContext,
  siteFilter: string | null,
  outcome: BillingRunOutcome,
): Promise<void> {
  const requests = await sql.query<{ id: string; site_id: string }>(
    `select s.id, s.site_id
       from public.sos_requests s
      where s.status = 'resolved'
        and s.deleted_at is null
        and s.billing_waived_at is null
        and ($1::uuid is null or s.site_id = $1::uuid)
        and not exists (
          select 1 from public.charges c
           where c.charge_type = 'sos' and c.source_id = s.id
        )
      order by s.resolved_at`,
    [siteFilter],
  );

  for (const request of requests) {
    const result = await issueSosCharge(sql, context, request.id);
    if (result.ok) {
      outcome.issued.push(result.issued);
    } else if (result.alreadyBilled === true) {
      await recordSkip(sql, outcome, {
        chargeType: 'sos',
        siteId: request.site_id,
        sourceId: request.id,
        period: null,
      });
    } else if (result.nothingToBill === true) {
      // Nothing to invoice, and an invoice for zero is noise a customer reads.
      continue;
    } else {
      outcome.problems.push({ chargeType: 'sos', sourceId: request.id, reason: result.reason });
    }
  }
}

export interface BillingRunInput {
  period: BillingPeriod;
  /**
   * The calendar month before `period`, where the owner's completion rule
   * (2026-10-01, finding 3א) may still fill a hole: a site whose plan was in
   * force and never billed. Bounded to that one month, never before the
   * plan's start, and never a month that already has a charge. Null or absent
   * on a run for an explicitly named month.
   */
  completionPeriod?: BillingPeriod | null;
  /** One site, or every site the caller can reach. */
  siteId: string | null;
  /** Which sources to bill. Defaults to all of the ones that have a price. */
  sources?: readonly ChargeType[];
}

/**
 * Approved catalog surcharges (DECISIONS.md section 40): each is its own
 * charge, the catalog amount before VAT with VAT on top, issued only for an
 * application whose approval is recorded — who, when, how. The database
 * refuses a surcharge charge for anything else.
 */
async function billSurcharges(
  sql: SqlExecutor,
  context: BillingContext,
  siteFilter: string | null,
  outcome: BillingRunOutcome,
): Promise<void> {
  const rows = await sql.query<{
    id: string;
    site_id: string;
    name: string;
    amount: string;
    decided_at: Date;
    approval_channel: string;
    decided_by: string | null;
  }>(
    `select a.id, a.site_id, a.name, a.amount::text as amount, a.decided_at, a.approval_channel,
            coalesce(
              (select cu.full_name from public.customer_users cu where cu.id = a.approved_by_customer_user_id),
              a.approver_name
            ) as decided_by
       from public.surcharge_applications a
      where a.status = 'approved'
        and ($1::uuid is null or a.site_id = $1::uuid)
        and not exists (
          select 1 from public.charges c where c.charge_type = 'surcharge' and c.source_id = a.id
        )
      order by a.decided_at`,
    [siteFilter],
  );

  const CHANNEL: Readonly<Record<string, string>> = {
    in_app: 'באפליקציה',
    phone: 'בטלפון',
    whatsapp: 'בוואטסאפ',
    email: 'בדוא"ל',
    in_person: 'פנים אל פנים',
  };

  for (const row of rows) {
    const plan = await planInForce(sql, row.site_id, businessDate(row.decided_at));
    const issued = await insertCharge(sql, context, {
      siteId: row.site_id,
      chargeType: 'surcharge',
      sourceId: row.id,
      netAmount: asBranded<MoneyString>(row.amount),
      description: `תוספת: ${row.name} — אושרה ${CHANNEL[row.approval_channel] ?? row.approval_channel} על ידי ${row.decided_by ?? 'הלקוח'} ב-${businessDate(row.decided_at)}`,
      plan,
      period: null,
      details: {
        approval_channel: row.approval_channel,
        decided_by: row.decided_by,
        decided_at: row.decided_at.toISOString(),
      },
    });
    if (issued === null) {
      await recordSkip(sql, outcome, {
        chargeType: 'surcharge',
        siteId: row.site_id,
        sourceId: row.id,
        period: null,
      });
    } else outcome.issued.push(issued);
  }
}

export const BILLABLE_SOURCES: readonly ChargeType[] = [
  'plan_monthly',
  'overage',
  'quote_work',
  'sos',
  'surcharge',
];

/**
 * Runs the billing pass.
 *
 * The caller supplies the transaction boundary. In the route each site gets
 * its own, so one malformed site cannot roll back a month's invoicing for
 * everybody else.
 */
export async function runBilling(
  sql: SqlExecutor,
  context: BillingContext,
  input: BillingRunInput,
): Promise<BillingRunOutcome> {
  const outcome: BillingRunOutcome = {
    period: input.period,
    issued: [],
    skipped: 0,
    skippedSources: [],
    problems: [],
  };

  const sources = input.sources ?? BILLABLE_SOURCES;

  if (sources.includes('plan_monthly')) {
    if (input.completionPeriod != null) {
      await billPlans(sql, context, input.completionPeriod, input.siteId, outcome, {
        completion: true,
      });
    }
    await billPlans(sql, context, input.period, input.siteId, outcome);
  }
  if (sources.includes('overage')) {
    await billOverages(sql, context, input.siteId, outcome);
  }
  if (sources.includes('quote_work')) {
    await billQuotes(sql, context, input.siteId, outcome);
  }
  if (sources.includes('surcharge')) {
    await billSurcharges(sql, context, input.siteId, outcome);
  }
  if (sources.includes('sos')) {
    await billSosCallOuts(sql, context, input.siteId, outcome);
  }

  return outcome;
}
