import {
  buildChargeSnapshot,
  businessDate,
  chargeAmountsFor,
  isBillableAmount,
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
import type { SqlExecutor } from './database.ts';
import { recordBusinessEvent } from './events.ts';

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
 *   * **It bills per site, in its own transaction.** A site whose data is
 *     malformed must not roll back everybody else's invoices.
 *   * **It invents no prices.** An overage is worth what the customer
 *     approved; a quote is worth what was agreed; a month is worth the plan in
 *     force. Where the schema holds no price, this file issues no charge —
 *     see the note on SOS below.
 */

/*
 * SOS call-outs are not billed here.
 *
 * `charges.charge_type` includes `sos` and STATE_MACHINES.md section 3 refers
 * to "the eventual charges record" for a late arrival, so an SOS is plainly
 * meant to be billable. But no document defines what one costs: `sos_requests`
 * has no price column, no rate is stored anywhere in the schema, and neither
 * the ERD nor Doc 2 gives a formula.
 *
 * Rather than invent a number that would appear on a customer's invoice, this
 * run leaves SOS unbilled and the gap is recorded in the implementation plan.
 * Everything else bills normally; the day a price exists, `sos` joins the list
 * below and the unique index already reserves its slot.
 */

export interface ChargeIssued {
  chargeId: string;
  siteId: string;
  chargeType: ChargeType;
  sourceId: string;
  amount: MoneyString;
  vatAmount: MoneyString;
}

export interface BillingRunOutcome {
  period: BillingPeriod;
  issued: ChargeIssued[];
  /** Sources that were already billed. Reported so a rerun is visibly a no-op. */
  skipped: number;
  /** Sources that could not be billed, with the reason. Never silent. */
  problems: { chargeType: ChargeType; sourceId: string; reason: string }[];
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
  valid_from: IsoDate;
}

/** The plan version in force on a date, or null when the site had none then. */
async function planInForce(
  sql: SqlExecutor,
  siteId: string,
  onDate: IsoDate,
): Promise<PlanVersionRow | null> {
  const rows = await sql.query<PlanVersionRow>(
    `select id, site_id, plan_type::text as plan_type, visits_per_month,
            hours_per_visit::text as hours_per_visit, monthly_price::text as monthly_price,
            min_visits_guaranteed, discount_notes, valid_from
       from public.site_plans
      where site_id = $1 and valid_from <= $2::date and (valid_to is null or valid_to > $2::date)`,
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
  context: RequestContext,
  input: InsertChargeInput,
): Promise<ChargeIssued | null> {
  const amounts = chargeAmountsFor(input.netAmount);
  const snapshot = buildChargeSnapshot({
    plan: snapshotPlan(input.plan),
    source: { type: input.chargeType, id: input.sourceId, description: input.description },
    amounts,
    period: input.period,
  });

  const rows = await sql.query<{ id: string }>(
    `insert into public.charges
       (site_id, charge_type, source_id, amount, vat_amount, plan_snapshot, description,
        billing_period_start, billing_period_end)
     values ($1, $2::public.charge_type, $3, $4::numeric, $5::numeric, $6::jsonb, $7,
             $8::date, $9::date)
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
  };
}

/**
 * The monthly subscription charge.
 *
 * One per site per month, at the plan version in force on the first day of the
 * period. A site that changes plan mid-month is billed once, at the terms it
 * started the month on — the schema has no proration and no document defines
 * one, and the thirty-day notice on a plan change means the office chooses the
 * date the new terms begin.
 */
async function billPlans(
  sql: SqlExecutor,
  context: RequestContext,
  period: BillingPeriod,
  siteFilter: string | null,
  outcome: BillingRunOutcome,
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
    const plan = await planInForce(sql, site.id, period.start);
    if (plan === null) continue;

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

    if (issued === null) outcome.skipped += 1;
    else outcome.issued.push(issued);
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
  context: RequestContext,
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

    if (issued === null) outcome.skipped += 1;
    else outcome.issued.push(issued);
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
  context: RequestContext,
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

    if (issued === null) outcome.skipped += 1;
    else outcome.issued.push(issued);
  }
}

export interface BillingRunInput {
  period: BillingPeriod;
  /** One site, or every site the caller can reach. */
  siteId: string | null;
  /** Which sources to bill. Defaults to all of the ones that have a price. */
  sources?: readonly ChargeType[];
}

export const BILLABLE_SOURCES: readonly ChargeType[] = ['plan_monthly', 'overage', 'quote_work'];

/**
 * Runs the billing pass.
 *
 * The caller supplies the transaction boundary. In the route each site gets
 * its own, so one malformed site cannot roll back a month's invoicing for
 * everybody else.
 */
export async function runBilling(
  sql: SqlExecutor,
  context: RequestContext,
  input: BillingRunInput,
): Promise<BillingRunOutcome> {
  const outcome: BillingRunOutcome = {
    period: input.period,
    issued: [],
    skipped: 0,
    problems: [],
  };

  const sources = input.sources ?? BILLABLE_SOURCES;

  if (sources.includes('plan_monthly')) {
    await billPlans(sql, context, input.period, input.siteId, outcome);
  }
  if (sources.includes('overage')) {
    await billOverages(sql, context, input.siteId, outcome);
  }
  if (sources.includes('quote_work')) {
    await billQuotes(sql, context, input.siteId, outcome);
  }

  return outcome;
}
