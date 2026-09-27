import type { IsoDate, VersionStatus } from '@argaman/shared-types';

import { billingPeriodFor } from './billing.ts';
import { businessDate } from './time.ts';

/**
 * Which version is in effect: one rule, for every dated version the system
 * keeps (a site's plan, a site's contract terms).
 *
 * A version is in effect on business date D when
 *
 *     valid_from <= D < valid_to        (a null valid_to is open-ended)
 *
 * and D is always a business date in Asia/Jerusalem — never the UTC date of an
 * instant. On 30.09.2026 at 23:30 in Israel it is 20:30 UTC and still the 30th;
 * half an hour later it is 21:00 UTC, still the 30th in UTC, and already the
 * 1st of October in the business the customer pays. A version that ends on
 * 01.10 is over at that instant.
 *
 * Why this file exists (release-gates round, 2026-09-27): "the version whose
 * `valid_to` is null" was being used as "the version in force". The two are the
 * same only until a change is agreed. A change takes thirty days' notice, so
 * every change creates an open-ended version that starts in the future, and
 * for those thirty days the open-ended row is the *next* plan, not the current
 * one — the site card showed October's terms as current on 27.09 while the
 * September quota on the same screen, which asked by date, was right. Every
 * selection now asks this file (or its SQL shape, `versions-sql.ts` in
 * server-core, which is tested against it) and nothing asks `valid_to`.
 *
 * Dates are compared as `YYYY-MM-DD` strings, which order the same way the
 * calendar does; nothing is parsed into a `Date`.
 */

/** The dates a version covers: `validFrom` inclusive, `validTo` exclusive, null = open. */
export interface EffectivePeriod {
  validFrom: IsoDate | string;
  validTo: IsoDate | string | null;
}

/** The period of an API or database row, which spells the columns in snake case. */
export function periodOfRow(row: {
  valid_from: IsoDate | string;
  valid_to: IsoDate | string | null;
}): EffectivePeriod {
  return { validFrom: row.valid_from, validTo: row.valid_to };
}

/** The rule itself: `validFrom <= date < validTo`, a null `validTo` being open. */
export function isInEffectOn(period: EffectivePeriod, date: IsoDate | string): boolean {
  return period.validFrom <= date && (period.validTo === null || date < period.validTo);
}

/**
 * Where a version stands on a date — the status every screen shows beside a
 * version ("בתוקף כעת" / "עתידית" / "הסתיימה"), from the same rule.
 */
export function versionStatusOn(period: EffectivePeriod, date: IsoDate | string): VersionStatus {
  if (date < period.validFrom) return 'upcoming';
  if (period.validTo !== null && date >= period.validTo) return 'ended';
  return 'in_effect';
}

/**
 * The version in effect on a date, or null when there was none.
 *
 * The database refuses two overlapping versions of one site (a GiST exclusion
 * on `daterange(valid_from, valid_to)`), so at most one qualifies; if bad data
 * ever let two through, the later start wins, so the answer never depends on
 * the order the rows arrived in.
 */
export function versionInEffectOn<T>(
  versions: readonly T[],
  date: IsoDate | string,
  periodOf: (version: T) => EffectivePeriod,
): T | null {
  let found: T | null = null;
  for (const version of versions) {
    if (!isInEffectOn(periodOf(version), date)) continue;
    if (found === null || periodOf(version).validFrom > periodOf(found).validFrom) found = version;
  }
  return found;
}

/** The version in effect at an instant: its business date, in Asia/Jerusalem. */
export function versionInEffectAt<T>(
  versions: readonly T[],
  instant: Date,
  periodOf: (version: T) => EffectivePeriod,
): T | null {
  return versionInEffectOn(versions, businessDate(instant), periodOf);
}

/**
 * The next version to take effect after a date — the one a screen announces
 * as "עתידית — מתחילה ב-…" beside the one in effect. Null when nothing is
 * scheduled.
 */
export function nextVersionAfter<T>(
  versions: readonly T[],
  date: IsoDate | string,
  periodOf: (version: T) => EffectivePeriod,
): T | null {
  let found: T | null = null;
  for (const version of versions) {
    const { validFrom } = periodOf(version);
    if (validFrom <= date) continue;
    if (found === null || validFrom < periodOf(found).validFrom) found = version;
  }
  return found;
}

/**
 * The version that governs a whole service month: the one in effect on the
 * first day of that month (DECISIONS.md §2 — "a month is billed once, at the
 * terms it started on" — and §40 — "a month's quota is the plan in force on
 * the first of the month"). A version that starts on the 15th governs from
 * the next month; a month that started with no version has none, and is
 * neither billed nor granted a quota.
 */
export function versionForMonth<T>(
  versions: readonly T[],
  anyDateInMonth: IsoDate,
  periodOf: (version: T) => EffectivePeriod,
): T | null {
  return versionInEffectOn(versions, billingPeriodFor(anyDateInMonth).start, periodOf);
}

/**
 * Whether a version is in effect on any day of `[from, to]`, both inclusive —
 * the same rule asked of a range, for work spread over days (the rolling
 * schedule).
 */
export function isInEffectDuring(
  period: EffectivePeriod,
  from: IsoDate | string,
  to: IsoDate | string,
): boolean {
  return period.validFrom <= to && (period.validTo === null || period.validTo > from);
}
