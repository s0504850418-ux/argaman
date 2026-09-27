-- ARGAMAN — one monthly plan charge per site per calendar month, whatever day
-- the period says it starts on.
--
-- DECISIONS.md section 2: a month is billed once, at the terms it started on,
-- and an issued charge never changes silently. Doc 2 section 11: a critical
-- job run twice by mistake creates no duplicate.
--
-- The backstop until now was `charges_one_plan_charge_per_period`, unique on
-- (site_id, billing_period_start). The billing run always starts a period on
-- the first of the month (`billingPeriodFor`), so the run itself could never
-- duplicate a month — but the database only knew "one charge per start date".
-- A second October charge for the same site starting on 2 October, written by
-- any other path (a script, a repair, a future client), was accepted: the
-- month would be billed twice and the database would not object.
--
-- The key is now the calendar month of the start, so a duplicate month is
-- impossible rather than merely avoided. `date_trunc` on a `timestamp` (not
-- `timestamptz`) is immutable, so the key never depends on a session's
-- timezone: a date has none.
--
-- Checked on Staging (read-only, 2026-09-27) before this was written: 15
-- plan_monthly charges, no two for the same site in the same month, every one
-- a whole month starting on the 1st. So the index builds there as it does on
-- an empty database.
--
-- Rollback: drop index charges_one_plan_charge_per_month; then recreate
-- charges_one_plan_charge_per_period as in 20260910090000_billing_idempotency.sql.

create unique index charges_one_plan_charge_per_month
  on public.charges (site_id, (date_trunc('month', billing_period_start::timestamp)))
  where charge_type = 'plan_monthly';

comment on index public.charges_one_plan_charge_per_month is
  'A month is billed once per site: keyed on the calendar month of the period start, so a second charge for the same month cannot be written by any path (DECISIONS.md section 2).';

-- Strictly weaker than the index above, which makes it redundant.
drop index if exists public.charges_one_plan_charge_per_period;
