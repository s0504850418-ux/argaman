import {
  buildPlanChange,
  businessDate,
  checkPlanChange,
  defaultFreezeTerms,
  nextPlanBillingDate,
  nextVersionAfter,
  proratedFirstPeriod,
  periodOfRow,
  versionInEffectOn,
  versionStatusOn,
} from '@argaman/business-rules';
import type { PlanTerms, PlanVersion } from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type { IsoDate, MoneyString, PlanType, RequestContext, SiteId } from '@argaman/shared-types';
import { changePlanSchema, freezePlanSchema } from '@argaman/shared-validation';
import type {
  ChangePlanInput,
  FreezePlanInput,
  InitialPlanInput,
  RecurringPatternInput,
} from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { recordBusinessEvent } from '../events.ts';
import { success } from '../http.ts';
import { loadSite } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';
import { generateVisitsForPlan, withdrawFutureVisits } from '../scheduling-service.ts';

/**
 * The plan lifecycle: read the versions, change them, freeze them.
 *
 * The one rule underneath all of it is that a plan row is never edited to
 * change price or terms. A change closes the current version and inserts a new
 * one, so a charge issued last month still resolves to the terms that were in
 * force when it was issued. The database enforces the same thing from below —
 * versions for a site may not overlap, and only one may be open-ended — which
 * is what turns a mistake here into a failed transaction rather than a site
 * with two plans.
 *
 * Every change also rewrites the schedule, because a plan that says four
 * visits a month and a calendar that says two is a promise the office does not
 * know it has broken. Only future scheduled visits are touched.
 */

interface SitePlanRow {
  id: string;
  site_id: string;
  based_on_template_id: string | null;
  plan_type: PlanType;
  visits_per_month: number;
  hours_per_visit: string;
  monthly_price: string;
  sos_hourly_rate: string | null;
  min_visits_guaranteed: number | null;
  discount_notes: string | null;
  valid_from: IsoDate;
  valid_to: IsoDate | null;
  change_reason: string | null;
  created_at: Date;
}

const PLAN_COLUMNS = `id, site_id, based_on_template_id, plan_type::text as plan_type,
        visits_per_month, hours_per_visit::text as hours_per_visit,
        monthly_price::text as monthly_price,
        sos_hourly_rate::text as sos_hourly_rate, min_visits_guaranteed, discount_notes,
        valid_from, valid_to, change_reason, created_at`;

function toPlanVersion(row: SitePlanRow): PlanVersion {
  return {
    planType: row.plan_type,
    visitsPerMonth: row.visits_per_month,
    hoursPerVisit: row.hours_per_visit,
    monthlyPrice: asBranded<MoneyString>(row.monthly_price),
    minVisitsGuaranteed: row.min_visits_guaranteed,
    validFrom: row.valid_from,
    validTo: row.valid_to,
  };
}

/**
 * The wire shape of one version. With `onDate`, it carries `status` — where
 * the version stands on that business date (`in_effect` / `upcoming` /
 * `ended`), from the one rule — so no screen derives it from `valid_to`.
 */
function serialisePlan(row: SitePlanRow, onDate?: IsoDate) {
  return {
    ...(onDate === undefined ? {} : { status: versionStatusOn(periodOfRow(row), onDate) }),
    id: row.id,
    site_id: row.site_id,
    based_on_template_id: row.based_on_template_id,
    plan_type: row.plan_type,
    visits_per_month: row.visits_per_month,
    hours_per_visit: row.hours_per_visit,
    monthly_price: row.monthly_price,
    sos_hourly_rate: row.sos_hourly_rate,
    min_visits_guaranteed: row.min_visits_guaranteed,
    discount_notes: row.discount_notes,
    valid_from: row.valid_from,
    valid_to: row.valid_to,
    change_reason: row.change_reason,
  };
}

async function loadPlanVersions(sql: SqlExecutor, siteId: string): Promise<SitePlanRow[]> {
  return sql.query<SitePlanRow>(
    `select ${PLAN_COLUMNS} from public.site_plans
      where site_id = $1
      order by valid_from desc`,
    [siteId],
  );
}

/**
 * The latest version: the open-ended one, which a new change or freeze
 * follows and closes (the database allows one per site). It is **not** the
 * version in force — for the thirty days' notice every change takes, the
 * latest version starts in the future — and nothing that shows or prices a
 * plan reads it; they ask `versionInEffectOn` (release-gates round,
 * 2026-09-27). A change is checked against it because the new version comes
 * after it: upgrade-only compares with the terms being superseded, and the
 * start date must follow the last one agreed.
 */
function latestVersion(rows: readonly SitePlanRow[]): SitePlanRow | null {
  return rows.find((row) => row.valid_to === null) ?? null;
}

export const getSitePlanRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/sites/:id/plan',
  handle: async ({ context, database, params, meta }) => {
    const siteId = params['id']!;
    const site = await loadSite(database, siteId);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'site_plans',
      action: 'read',
      siteId: asBranded<SiteId>(siteId),
      // The customer half of the matrix grants the account owner their own
      // current plan and summary; the site is already inside their scope.
      ownership: { isOwnRecord: true },
    });

    /*
     * Which version is "current" is the one rule (`versions.ts`): the version
     * in effect on today's business date in Asia/Jerusalem. Not the
     * open-ended row — on 27.09 a site whose new terms start on 01.10 has its
     * September terms in force, and the card, the portal and the quota on the
     * same screen must all say so. The next version to start is `upcoming`,
     * and every version carries its `status` on the same date.
     */
    const today = businessDate(context.now);
    const versions = await loadPlanVersions(database, siteId);
    const current = versionInEffectOn(versions, today, periodOfRow);
    const upcoming = nextVersionAfter(versions, today, periodOfRow);

    // The weekly rhythm of the version in force; before a site's first
    // version starts, the one it will follow.
    const patternsOf = current ?? upcoming;
    const patterns =
      patternsOf === null
        ? []
        : await database.query<{
            id: string;
            frequency: string;
            day_of_week: number;
            start_time_local: string;
            duration_minutes: number;
            anchor_date: IsoDate;
            interval_days: number | null;
          }>(
            `select id, frequency::text as frequency, day_of_week, start_time_local,
                    duration_minutes, anchor_date, interval_days
               from public.recurring_visit_patterns
              where site_plan_id = $1 and deleted_at is null and active
              order by day_of_week`,
            [patternsOf.id],
          );

    return {
      status: 200,
      body: success(
        {
          business_date: today,
          current: current === null ? null : serialisePlan(current, today),
          upcoming: upcoming === null ? null : serialisePlan(upcoming, today),
          /*
           * When the billing run will next invoice this site (round 2d
           * part 3, item ג): computed by the server from billPlans' own
           * conditions — a version in force on a first-of-month, a price
           * worth billing, an active site — so the screens stop deriving it
           * locally and missing the conditions. Null reads "no run in sight".
           */
          next_billing_date:
            site.status === 'active' ? nextPlanBillingDate(versions, today, periodOfRow) : null,
          /*
           * The site's very first month, when its first plan started mid-month
           * and that partial month is still unbilled (finding 3ב): the next
           * charge will be prorated over exactly this period, and the screens
           * say so beside the date instead of letting the figure surprise.
           */
          first_prorated_period: await (async () => {
            const firstVersion = versions[versions.length - 1];
            if (
              site.status !== 'active' ||
              firstVersion === undefined ||
              firstVersion.valid_from.endsWith('-01')
            ) {
              return null;
            }
            const billed = await database.query<{ billed: boolean }>(
              `select exists (
                 select 1 from public.charges c
                  where c.charge_type = 'plan_monthly' and c.site_id = $1
                    and date_trunc('month', c.billing_period_start::timestamp)
                        = $2::date::timestamp
               ) as billed`,
              [siteId, `${firstVersion.valid_from.slice(0, 7)}-01`],
            );
            if (billed[0]?.billed === true) return null;
            const prorated = proratedFirstPeriod(firstVersion.valid_from);
            return { start: prorated.start, end: prorated.end };
          })(),
          // Versioned reads, per API_CONTRACTS.md section 4: the history is
          // what makes a past charge explicable.
          history: versions.map((version) => serialisePlan(version, today)),
          patterns,
        },
        meta,
      ),
    };
  },
};

/**
 * Applies a change: close the old version, insert the new one, rewrite the
 * future schedule. All three in one transaction, because a closed version with
 * no successor leaves the site with no plan at all.
 */
async function applyPlanChange(
  tx: SqlExecutor,
  context: RequestContext,
  input: {
    siteId: string;
    current: SitePlanRow | null;
    proposed: PlanTerms;
    basedOnTemplateId: string | null;
    validFrom: IsoDate;
    changeReason: string | null;
    discountNotes: string | null;
    /** The package's emergency rate, carried onto the new version. */
    sosHourlyRate: string | null;
    pattern: RecurringPatternInput | null;
    audit: (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];
  },
): Promise<{ plan: SitePlanRow; withdrawn: number; created: number }> {
  if (context.actor.kind !== 'employee') {
    // The matrix gives no customer role authority to change a plan, so this is
    // unreachable through the check above; asserted here because the column is
    // NOT NULL and a wrong value would be a data problem rather than a refusal.
    throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
  }

  const change = buildPlanChange({
    current: input.current === null ? null : toPlanVersion(input.current),
    proposed: input.proposed,
    validFrom: input.validFrom,
  });

  if (change.closePrevious !== null && input.current !== null) {
    await tx.query(`update public.site_plans set valid_to = $2::date where id = $1`, [
      input.current.id,
      change.closePrevious.validTo,
    ]);
  }

  const inserted = await tx.query<SitePlanRow>(
    `insert into public.site_plans
       (site_id, based_on_template_id, plan_type, visits_per_month, hours_per_visit,
        monthly_price, sos_hourly_rate, min_visits_guaranteed, discount_notes, valid_from,
        valid_to, change_reason, created_by)
     values ($1, $2, $3::public.plan_type, $4, $5::numeric, $6::numeric, $7::numeric, $8, $9,
             $10::date, null, $11, $12)
     returning ${PLAN_COLUMNS}`,
    [
      input.siteId,
      input.basedOnTemplateId,
      change.insert.planType,
      change.insert.visitsPerMonth,
      change.insert.hoursPerVisit,
      change.insert.monthlyPrice,
      input.sosHourlyRate,
      change.insert.minVisitsGuaranteed,
      input.discountNotes,
      change.insert.validFrom,
      input.changeReason,
      context.actor.employeeId,
    ],
  );

  const plan = inserted[0]!;

  // The old schedule belonged to the old terms. Withdraw the future visits it
  // produced before generating the ones the new terms call for, so a site does
  // not end up carrying both.
  const withdrawn = await withdrawFutureVisits(tx, context, {
    siteId: input.siteId,
    fromDate: input.validFrom,
    reason: 'שינוי מסלול',
  });

  if (input.pattern !== null) {
    await tx.query(
      `insert into public.recurring_visit_patterns
         (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes,
          anchor_date, interval_days)
       values ($1, $2::public.visit_frequency, $3, $4::time, $5, $6::date, $7)`,
      [
        plan.id,
        input.pattern.frequency,
        input.pattern.day_of_week,
        input.pattern.start_time_local,
        input.pattern.duration_minutes,
        input.pattern.anchor_date,
        input.pattern.interval_days ?? null,
      ],
    );
  } else if (input.current !== null) {
    // No new pattern means the cadence is unchanged, so the existing one is
    // copied onto the new version rather than left pointing at a closed one.
    await tx.query(
      `insert into public.recurring_visit_patterns
         (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes,
          anchor_date, interval_days, active)
       select $1, frequency, day_of_week, start_time_local, duration_minutes,
              anchor_date, interval_days, active
         from public.recurring_visit_patterns
        where site_plan_id = $2 and deleted_at is null and active`,
      [plan.id, input.current.id],
    );
  }

  const generation = await generateVisitsForPlan(tx, {
    sitePlanId: plan.id,
    siteId: input.siteId,
    now: context.now,
    // The new terms start when they start; nothing before that date changes.
    from: input.validFrom,
  });

  await writeAuditEntry(tx, context, {
    action: input.audit,
    entityType: 'site_plans',
    entityId: plan.id,
    siteId: asBranded<SiteId>(input.siteId),
    previousValue: input.current === null ? null : serialisePlan(input.current),
    newValue: serialisePlan(plan),
  });

  await recordBusinessEvent(tx, {
    type: 'plan_changed',
    relatedEntityType: 'site_plans',
    relatedEntityId: plan.id,
    siteId: asBranded<SiteId>(input.siteId),
    payload: {
      plan_type: plan.plan_type,
      valid_from: plan.valid_from,
      visits_withdrawn: withdrawn,
      visits_created: generation.created,
    },
  });

  return { plan, withdrawn, created: generation.created };
}

/**
 * A new site's first plan, inside the transaction that creates the site
 * (`POST /sites` with `plan`, round 2a item 9).
 *
 * The same shared rules and the same writer a plan change uses — a first
 * version has nothing to follow, so the notice and upgrade rules pass by
 * themselves (`checkPlanChange` with no current version) — and the pattern
 * is required, so the site's visits are generated here and now.
 */
export async function createFirstPlan(
  tx: SqlExecutor,
  context: RequestContext,
  input: { siteId: string; plan: InitialPlanInput },
): Promise<{ plan: ReturnType<typeof serialisePlan>; visitsCreated: number }> {
  const proposed: PlanTerms = {
    planType: 'standard',
    visitsPerMonth: input.plan.visits_per_month,
    hoursPerVisit: input.plan.hours_per_visit,
    monthlyPrice: asBranded<MoneyString>(input.plan.monthly_price),
    minVisitsGuaranteed: null,
  };
  const verdict = checkPlanChange({
    current: null,
    proposed,
    validFrom: asBranded<IsoDate>(input.plan.valid_from),
    now: context.now,
  });
  if (!verdict.ok) {
    throw new ApiError(verdict.code, verdict.message, {
      field: `plan.${verdict.field ?? 'valid_from'}`,
    });
  }
  const result = await applyPlanChange(tx, context, {
    siteId: input.siteId,
    current: null,
    proposed,
    basedOnTemplateId: input.plan.based_on_template_id ?? null,
    validFrom: asBranded<IsoDate>(input.plan.valid_from),
    changeReason: input.plan.change_reason,
    discountNotes: input.plan.discount_notes,
    sosHourlyRate: input.plan.sos_hourly_rate ?? null,
    pattern: input.plan.pattern,
    audit: AUDIT_ACTIONS.PLAN_CHANGED,
  });
  return {
    plan: serialisePlan(result.plan, businessDate(context.now)),
    visitsCreated: result.created,
  };
}

export const changeSitePlanRoute: RouteDefinition<ChangePlanInput, never> = {
  method: 'POST',
  pattern: '/sites/:id/plan/change',
  bodySchema: changePlanSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const siteId = params['id']!;
    await loadSite(database, siteId);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'site_plans',
      action: 'create',
      siteId: asBranded<SiteId>(siteId),
    });

    const versions = await loadPlanVersions(database, siteId);
    // The version this one follows and closes: the latest agreed, which may
    // not be in effect yet (`latestVersion`). Never the version in force.
    const current = latestVersion(versions);

    const proposed: PlanTerms = {
      planType: body.plan_type,
      visitsPerMonth: body.visits_per_month,
      hoursPerVisit: body.hours_per_visit,
      monthlyPrice: asBranded<MoneyString>(body.monthly_price),
      minVisitsGuaranteed: body.min_visits_guaranteed ?? null,
    };

    // Upgrade-only, thirty days' notice, no overlapping versions — all decided
    // by the shared rules, so the Admin form and the API cannot disagree.
    const verdict = checkPlanChange({
      current: current === null ? null : toPlanVersion(current),
      proposed,
      validFrom: asBranded<IsoDate>(body.valid_from),
      now: context.now,
    });

    if (!verdict.ok) {
      throw new ApiError(verdict.code, verdict.message, {
        ...(verdict.field ? { field: verdict.field } : {}),
      });
    }

    const result = await database.transaction((tx) =>
      applyPlanChange(tx, context, {
        siteId,
        current,
        proposed,
        basedOnTemplateId: body.based_on_template_id ?? null,
        validFrom: asBranded<IsoDate>(body.valid_from),
        changeReason: body.change_reason,
        discountNotes: body.discount_notes,
        sosHourlyRate: body.sos_hourly_rate ?? null,
        pattern: body.pattern ?? null,
        audit: AUDIT_ACTIONS.PLAN_CHANGED,
      }),
    );

    return {
      status: 201,
      body: success(
        {
          plan: serialisePlan(result.plan, businessDate(context.now)),
          visits_withdrawn: result.withdrawn,
          visits_created: result.created,
        },
        meta,
      ),
    };
  },
};

export const freezeSitePlanRoute: RouteDefinition<FreezePlanInput, never> = {
  method: 'POST',
  pattern: '/sites/:id/plan/freeze',
  bodySchema: freezePlanSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const siteId = params['id']!;
    await loadSite(database, siteId);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'site_plans',
      action: 'create',
      siteId: asBranded<SiteId>(siteId),
    });

    const versions = await loadPlanVersions(database, siteId);
    // The version this one follows and closes: the latest agreed, which may
    // not be in effect yet (`latestVersion`). Never the version in force.
    const current = latestVersion(versions);

    if (current === null) {
      throw new ApiError(API_ERROR_CODES.CONFLICT, 'אין מסלול פעיל להקפאה.');
    }

    if (current.plan_type === 'frozen') {
      throw new ApiError(API_ERROR_CODES.CONFLICT, 'המסלול כבר מוקפא.');
    }

    // Half the price and two guaranteed visits are the confirmed defaults, and
    // both are negotiated per customer, so an override is expected rather than
    // exceptional. The rest is derived from the plan in force so the office
    // cannot mistype terms the system already holds.
    const proposed = defaultFreezeTerms(toPlanVersion(current), {
      ...(body.monthly_price != null
        ? { monthlyPrice: asBranded<MoneyString>(body.monthly_price) }
        : {}),
      ...(body.min_visits_guaranteed != null
        ? { minVisitsGuaranteed: body.min_visits_guaranteed }
        : {}),
    });

    const verdict = checkPlanChange({
      current: toPlanVersion(current),
      proposed,
      validFrom: asBranded<IsoDate>(body.valid_from),
      now: context.now,
    });

    if (!verdict.ok) {
      throw new ApiError(verdict.code, verdict.message, {
        ...(verdict.field ? { field: verdict.field } : {}),
      });
    }

    const result = await database.transaction((tx) =>
      applyPlanChange(tx, context, {
        siteId,
        current,
        proposed,
        basedOnTemplateId: current.based_on_template_id,
        validFrom: asBranded<IsoDate>(body.valid_from),
        changeReason: body.change_reason ?? 'הקפאת מסלול',
        discountNotes: current.discount_notes,
        /*
         * A freeze carries the emergency rate forward.
         *
         * Freezing reduces the subscription and the visit commitment; nothing
         * in the confirmed defaults touches what a call-out costs. Dropping
         * the rate here would silently make every emergency during a freeze
         * unbillable, which is a price change nobody asked for.
         */
        sosHourlyRate: current.sos_hourly_rate,
        // A freeze keeps the cadence and changes the commercial terms, so the
        // existing pattern carries over.
        pattern: null,
        audit: AUDIT_ACTIONS.PLAN_FROZEN,
      }),
    );

    return {
      status: 201,
      body: success(
        {
          plan: serialisePlan(result.plan, businessDate(context.now)),
          visits_withdrawn: result.withdrawn,
          visits_created: result.created,
        },
        meta,
      ),
    };
  },
};

export const planRoutes = [getSitePlanRoute, changeSitePlanRoute, freezeSitePlanRoute];
