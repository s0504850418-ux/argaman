/**
 * Business constants confirmed in PRE_IMPLEMENTATION_CHECKLIST.md section 2
 * and Doc 2. These are policy values, not tuning knobs: changing one changes
 * what a customer is charged or when they may cancel, so they live in code
 * under test rather than in an environment variable.
 */

/** Doc 2 section 7 — storage is UTC, business display is Jerusalem. */
export const BUSINESS_TIMEZONE = 'Asia/Jerusalem';

/**
 * Doc 2 section 7 — Sunday through Thursday, 07:00 to 21:00 local. Since
 * 2026-09-27 this is also the **default** SOS service window of a site
 * (DECISIONS.md section 37); a site's contract terms may replace it.
 */
export const BUSINESS_DAYS = [0, 1, 2, 3, 4] as const;
export const BUSINESS_HOURS_START_LOCAL = '07:00';
export const BUSINESS_HOURS_END_LOCAL = '21:00';

/**
 * A visit may run over by up to this many minutes before it counts as an
 * overage at all ("standard deviation" tolerance, confirmed).
 */
export const OVERAGE_TOLERANCE_MINUTES = 20;

/**
 * SOS arrival SLA, measured from the commitment start — `sosCommitmentStart`
 * (DECISIONS.md section 38): the opening time if it falls inside the site's
 * service window, otherwise the opening of its next window. Never from
 * `requested_at` alone.
 */
export const SOS_ARRIVAL_SLA_HOURS = 3;

/**
 * From the fourth hour onward a late arrival flags the eventual charge for
 * compensation. The amount itself is an owner_admin judgement per incident,
 * recorded as a `credit_notes` row (ERD.md section 8).
 */
export const SOS_LATE_ARRIVAL_COMPENSATION_FROM_HOUR = 4;

/**
 * An emergency call still open this many hours after its commitment started
 * goes on the owner's home list the same day (DECISIONS.md section 39) — while
 * it is open, not after it has been billed. A technician who forgets to close
 * a call is the default, not an edge case.
 */
export const SOS_LONG_OPEN_HOURS = 6;

/**
 * A ticket whose actual time differs from its catalog tier's hour by more than
 * this share of the hour is flagged to management (DECISIONS.md section 40):
 * the tier is an estimate, and a large gap says the estimate or the work
 * needs a look.
 */
export const TIER_GAP_FLAG_RATIO = 0.5;

/**
 * The tier picker's estimate when a catalog tier has no `quota_hours` of its
 * own to show (every seeded tier has one — 1.00 hour — so this fallback is
 * not expected to be reached; it exists so the picker still shows a number
 * rather than nothing). Not a business rule with its own decision behind it
 * (unlike the constants around it), just a UI default that used to be
 * hardcoded separately on web and on the phone.
 */
export const TIER_QUOTA_FALLBACK_MINUTES = 60;

/**
 * Reminders stop for good this many hours after the arrival target. The call
 * is marked as needing manual handling and management is told once
 * (DECISIONS.md section 30).
 */
export const SOS_REMINDER_CEILING_HOURS_AFTER_TARGET = 3;

/** A customer may cancel a visit only this many days or more ahead. */
export const VISIT_CUSTOMER_CANCELLATION_MIN_DAYS_AHEAD = 7;

/**
 * A customer may cancel a ticket until 16:00 local on the day before its
 * visit. Hard cutoff, no override path.
 */
export const TICKET_CUSTOMER_CANCELLATION_DAYS_AHEAD = 1;
export const TICKET_CUSTOMER_CANCELLATION_CUTOFF_LOCAL_HOUR = 16;

/** A standard plan change takes effect no sooner than 30 days out. */
export const PLAN_CHANGE_NOTICE_DAYS = 30;

/** Freeze defaults, overridable per site. */
export const FREEZE_DEFAULT_PRICE_RATIO = 0.5;
export const FREEZE_DEFAULT_MIN_VISITS_GUARANTEED = 2;

/** Visits are generated this far forward, rolling (Doc 2 section 11). */
export const VISIT_GENERATION_HORIZON_MONTHS = 6;

/** Israeli VAT rate applied to charges. */
export const VAT_RATE = 0.18;

/** OFFLINE_SYNC_SPEC.md section 2 — today plus the next two calendar days. */
export const OFFLINE_ROLLING_WINDOW_DAYS = 3;
export const OFFLINE_CACHE_PURGE_AFTER_HOURS = 48;

/** API_CONTRACTS.md section 5 — idempotency replay window. */
export const IDEMPOTENCY_RETENTION_HOURS = 24;

/** Doc 2 section 19.8 / checklist section 8 — upload limits. */
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

/**
 * The private bucket ticket attachments live in.
 *
 * Declared in supabase/config.toml as non-public. Named here so the API layer
 * that signs URLs and the app that uploads to them cannot disagree about which
 * bucket they mean.
 */
export const TICKET_ATTACHMENTS_BUCKET = 'ticket-attachments';

/**
 * The private bucket an uploaded expense workbook lands in.
 *
 * Separate from attachments because the two have nothing in common but being
 * files: different MIME allow-list, different audience, and a workbook is read
 * once by the server and then only kept as evidence of what was imported.
 */
export const EXPENSE_IMPORTS_BUCKET = 'expense-imports';

/**
 * What an expense workbook may be.
 *
 * Mirrors the allow-list on the bucket in supabase/config.toml. The legacy
 * binary .xls format is accepted by the bucket but cannot be read by the
 * parser, which refuses it by name rather than producing nonsense.
 */
export const EXPENSE_IMPORT_MIME_TYPES = [
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-excel',
  'text/csv',
] as const;
export type ExpenseImportMimeType = (typeof EXPENSE_IMPORT_MIME_TYPES)[number];

/**
 * The technician hour cost: when a month has enough data to say one
 * (DECISIONS.md §41, owner instruction 2026-09-27, part D.6).
 *
 * The figure is field-crew costs in the month divided by the hours actually
 * worked in it. "בחודש בלי מספיק נתונים — תגיד שאין. אל תציג מספר שנראה אמין
 * ומבוסס על שתי שורות." So below either floor the API returns no number and
 * the reason, and the screen says "אין מספיק נתונים":
 *
 *   * fewer than 5 field-crew expense rows dated in the month — a month whose
 *     costs are one salary line and a fuel bill has not been recorded yet;
 *   * fewer than 20 worked hours — a handful of visits makes any division
 *     look precise and mean nothing.
 *
 * Both floors are policy, stated here so they are changed on purpose and
 * under test, never tuned quietly.
 */
export const TECHNICIAN_HOUR_COST_MIN_FIELD_CREW_EXPENSES = 5;
export const TECHNICIAN_HOUR_COST_MIN_WORKED_HOURS = 20;
export const ALLOWED_UPLOAD_MIME_TYPES = [
  'image/jpeg',
  'image/png',
  'image/heic',
  'image/webp',
  'application/pdf',
] as const;
export type AllowedUploadMimeType = (typeof ALLOWED_UPLOAD_MIME_TYPES)[number];

/** API_CONTRACTS.md section 6 — cursor pagination. */
export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 200;

/** Money is NUMERIC(12,2) throughout (ERD.md conventions). */
export const MONEY_SCALE = 2;
export const MONEY_PRECISION = 12;
export const DEFAULT_CURRENCY = 'ILS';

/**
 * SOS pricing (DECISIONS.md section 32, as amended 2026-09-27): the site's rate
 * is the call-out fee, which covers this many minutes of work, and the rate of
 * every hour beyond them, in proportion to the second. There is one rate per
 * call and no fixed second one.
 */
export const SOS_INCLUDED_MINUTES = 60;

/**
 * The packages' SOS rates in use today, as choices rather than as a rule.
 * (The name says "hourly" because the column it fills does; since section 32
 * the figure is the call-out fee including the first hour and the rate of
 * every hour after it.)
 *
 * An emergency call costs the rate of the site's contract terms, or when they
 * set none, of the customer's **package**. The plan's rate therefore lives on
 * the plan
 * (`site_plans.sos_hourly_rate`, snapshotted from `plan_templates`), where it
 * is versioned alongside every other term, and not here.
 *
 * These four are what the packages charge today — the owner's price list of
 * 2026-09-24: שירות בסיס 400, שירות דו חודשי 300, שירות שבועי 250, שירות
 * מקצועי 200 — offered so the office picks from a list instead of typing a
 * figure. They are deliberately **not** a constraint: `plan_templates` is
 * editable by management by design, and a fifth package at a fifth rate is a
 * business decision this file has no business refusing.
 */
export const SOS_HOURLY_RATE_OPTIONS = ['400.00', '300.00', '250.00', '200.00'] as const;
export type SosHourlyRateOption = (typeof SOS_HOURLY_RATE_OPTIONS)[number];

/**
 * The two ways to leave, and the Supabase scope each one means.
 *
 * `PRE_IMPLEMENTATION_CHECKLIST.md` section 8 asks for "logout all devices" as
 * its own action, which only has a meaning if the ordinary one is *not* that.
 * supabase-js defaults `signOut()` to `global`, so an ordinary sign-out that
 * passes no scope revokes every session the account holds: a technician
 * leaving the office computer would sign their own phone out in the field.
 *
 *   * `thisDevice` — `local`. Ends the session on this device only; every other
 *     browser and handset the account is signed in on keeps working.
 *   * `everywhere` — `global`. Revokes every refresh token the account holds,
 *     for the lost phone.
 *
 * One definition for both clients, so the web and the app cannot disagree about
 * what "sign out" means. Every `auth.signOut` call in the repository names one
 * of these, and a unit test refuses a call that names neither.
 */
export const SIGN_OUT_SCOPE = {
  thisDevice: 'local',
  everywhere: 'global',
} as const;
export type SignOutScope = (typeof SIGN_OUT_SCOPE)[keyof typeof SIGN_OUT_SCOPE];
