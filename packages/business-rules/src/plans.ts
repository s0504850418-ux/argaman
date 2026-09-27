import {
  API_ERROR_CODES,
  FREEZE_DEFAULT_MIN_VISITS_GUARANTEED,
  FREEZE_DEFAULT_PRICE_RATIO,
  PLAN_CHANGE_NOTICE_DAYS,
} from '@argaman/shared-types';
import type { IsoDate, MoneyString, PlanType } from '@argaman/shared-types';

import { money, multiplyByRatio, toMoneyString } from './money.ts';
import { RULE_OK, firstFailure, ruleFailure } from './rule-result.ts';
import type { RuleResult } from './rule-result.ts';
import { businessDate, daysBetweenIsoDates } from './time.ts';
import { versionInEffectOn } from './versions.ts';

/**
 * Plan versioning.
 *
 * A price or terms change never edits the row in place. It closes the current
 * version and inserts a new one, so a charge issued last month still resolves
 * to the terms that were in force when it was issued. Everything here produces
 * the pair of rows that expresses one change.
 */

export interface PlanTerms {
  planType: PlanType;
  visitsPerMonth: number;
  /** Hours per visit, as a decimal string for the same reason money is. */
  hoursPerVisit: string;
  monthlyPrice: MoneyString;
  minVisitsGuaranteed: number | null;
}

export interface PlanVersion extends PlanTerms {
  validFrom: IsoDate;
  validTo: IsoDate | null;
}

/**
 * Whether the proposed terms reduce the service level.
 *
 * Downgrades are not permitted, and the confirmed rule is about service rather
 * than price: a discount at the same service level is a commercial decision,
 * not a downgrade, and blocking it would stop the office doing something they
 * are allowed to do. A freeze reduces service by design and is handled
 * separately as a lateral move.
 */
export function isDowngrade(current: PlanTerms, proposed: PlanTerms): boolean {
  if (proposed.planType === 'frozen' || current.planType === 'frozen') return false;
  if (proposed.visitsPerMonth < current.visitsPerMonth) return true;
  return money(proposed.hoursPerVisit).minorUnits < money(current.hoursPerVisit).minorUnits;
}

/**
 * The notice period a change has to respect.
 *
 * A standard change takes effect no sooner than thirty days out. A freeze is
 * exempt: its lead time was settled per customer in negotiation, so the system
 * records what was agreed rather than imposing a period of its own.
 */
export function checkNoticePeriod(input: {
  proposed: PlanTerms;
  validFrom: IsoDate;
  now: Date;
}): RuleResult {
  if (input.proposed.planType === 'frozen') return RULE_OK;

  const today = businessDate(input.now);
  const daysAhead = daysBetweenIsoDates(today, input.validFrom);

  if (daysAhead < PLAN_CHANGE_NOTICE_DAYS) {
    return ruleFailure(
      API_ERROR_CODES.PLAN_NOTICE_PERIOD_NOT_MET,
      `שינוי מסלול נכנס לתוקף לאחר הודעה של ${PLAN_CHANGE_NOTICE_DAYS} ימים לפחות.`,
      'valid_from',
    );
  }

  return RULE_OK;
}

export function checkPlanChange(input: {
  current: PlanVersion | null;
  proposed: PlanTerms;
  validFrom: IsoDate;
  now: Date;
}): RuleResult {
  if (input.current === null) {
    // A site's first plan has nothing to downgrade from and nothing to give
    // notice about.
    return RULE_OK;
  }

  // Order matters. A start date that cannot be valid at all is reported as
  // invalid before it is reported as too soon: telling the office to wait
  // thirty days when the real problem is a backdated date sends them to the
  // wrong fix.
  return firstFailure(
    isDowngrade(input.current, input.proposed)
      ? ruleFailure(
          API_ERROR_CODES.PLAN_DOWNGRADE_NOT_PERMITTED,
          'לא ניתן להוריד מסלול. ניתן לשדרג או להקפיא.',
          'plan',
        )
      : RULE_OK,
    daysBetweenIsoDates(input.current.validFrom, input.validFrom) <= 0
      ? ruleFailure(
          API_ERROR_CODES.PLAN_VERSION_OVERLAP,
          'מסלול חדש חייב להתחיל אחרי המסלול הנוכחי.',
          'valid_from',
        )
      : RULE_OK,
    input.current.validTo !== null && input.validFrom < input.current.validTo
      ? ruleFailure(
          API_ERROR_CODES.PLAN_VERSION_OVERLAP,
          'תאריך התחילה של המסלול החדש חופף לגרסה קיימת.',
          'valid_from',
        )
      : RULE_OK,
    checkNoticePeriod({ proposed: input.proposed, validFrom: input.validFrom, now: input.now }),
  );
}

export interface PlanChangePlan {
  /** The update to apply to the outgoing version. */
  closePrevious: { validTo: IsoDate } | null;
  /** The row to insert. */
  insert: PlanVersion;
}

/**
 * Turns a requested change into the two writes that express it.
 *
 * Returned as data rather than executed here so the caller can apply both
 * inside one transaction: a closed version with no successor would leave the
 * site with no plan at all.
 */
export function buildPlanChange(input: {
  current: PlanVersion | null;
  proposed: PlanTerms;
  validFrom: IsoDate;
}): PlanChangePlan {
  return {
    closePrevious: input.current === null ? null : { validTo: input.validFrom },
    insert: { ...input.proposed, validFrom: input.validFrom, validTo: null },
  };
}

/**
 * The default terms for freezing a plan: half the standard price and two
 * guaranteed visits, both confirmed defaults and both overridable per site,
 * because the freeze terms are negotiated with each customer.
 */
export function defaultFreezeTerms(
  current: PlanTerms,
  overrides: { monthlyPrice?: MoneyString; minVisitsGuaranteed?: number } = {},
): PlanTerms {
  const halved = multiplyByRatio(
    current.monthlyPrice,
    BigInt(Math.round(FREEZE_DEFAULT_PRICE_RATIO * 100)),
    100n,
  );

  return {
    planType: 'frozen',
    visitsPerMonth: current.visitsPerMonth,
    hoursPerVisit: current.hoursPerVisit,
    monthlyPrice: overrides.monthlyPrice ?? toMoneyString(halved),
    minVisitsGuaranteed: overrides.minVisitsGuaranteed ?? FREEZE_DEFAULT_MIN_VISITS_GUARANTEED,
  };
}

/**
 * The version covering a given business date, or null when the site had no
 * plan then — the one rule of `versions.ts`, applied to plan versions.
 */
export function planVersionOn(versions: readonly PlanVersion[], date: IsoDate): PlanVersion | null {
  return versionInEffectOn(versions, date, (version) => version);
}

/**
 * The snapshot stored on a charge.
 *
 * Copied at charge time and never re-read from the plan afterwards, so a price
 * change next month cannot alter an invoice already issued.
 */
export function planSnapshot(
  version: PlanVersion,
  discountNotes: string | null,
): {
  plan_type: PlanType;
  visits_per_month: number;
  hours_per_visit: string;
  monthly_price: MoneyString;
  min_visits_guaranteed: number | null;
  valid_from: IsoDate;
  discount_notes: string | null;
} {
  return {
    plan_type: version.planType,
    visits_per_month: version.visitsPerMonth,
    hours_per_visit: version.hoursPerVisit,
    monthly_price: version.monthlyPrice,
    min_visits_guaranteed: version.minVisitsGuaranteed,
    valid_from: version.validFrom,
    discount_notes: discountNotes,
  };
}
