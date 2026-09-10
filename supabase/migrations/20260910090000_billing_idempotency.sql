-- ARGAMAN — the database-level backstop for a repeatable billing run.
--
-- Doc 2 section 11: "כל Job קריטי חייב להיות Idempotent - הרצה כפולה בטעות
-- לא יוצרת כפילות/נזק." Section 19.11 says the same about ordinary double
-- requests. The `charges.client_change_id` unique index already covers a
-- client-driven retry, but a scheduled billing run has no client and no such
-- id — its identity is what it is billing for, not who asked.
--
-- These two indexes make that identity explicit. They add no business rule:
-- both are restatements of what a charge already means. They exist so that a
-- job accidentally run twice, or two runs racing, cannot produce a second
-- invoice for work that has already been billed — a failure the service layer
-- alone could only make unlikely, never impossible.

-- ---------------------------------------------------------------------------
-- One monthly plan charge per site per billing period.
--
-- Keyed on the site rather than on the plan version. A site that changes plan
-- mid-month has two plan versions but is still one subscriber owing one
-- monthly amount, and keying on the version would let both bill the same
-- month.
-- ---------------------------------------------------------------------------
create unique index charges_one_plan_charge_per_period
  on public.charges (site_id, billing_period_start)
  where charge_type = 'plan_monthly';

comment on index public.charges_one_plan_charge_per_period is
  'A month is billed once per site. Keyed on the site, not the plan version, so a mid-month plan change cannot bill the month twice.';

-- ---------------------------------------------------------------------------
-- One charge per one-off source.
--
-- An SOS call-out, an approved overage and an accepted quote are each billed
-- exactly once. Unlike the monthly charge these have no period: the source
-- itself is the occasion.
-- ---------------------------------------------------------------------------
create unique index charges_one_charge_per_source
  on public.charges (charge_type, source_id)
  where charge_type in ('sos', 'overage', 'quote_work');

comment on index public.charges_one_charge_per_source is
  'An SOS, an overage and a quote are each billed once. The source is the occasion, so it is the key.';

-- ---------------------------------------------------------------------------
-- A monthly plan charge must say which month it covers.
--
-- The period columns are nullable because a one-off charge has no period. For
-- a plan_monthly charge the period is the whole basis of the amount, and a
-- charge with no period could not be reconciled against a month, nor caught by
-- the uniqueness above — a NULL never collides, so an unbounded number of
-- period-less monthly charges could otherwise accumulate for one site.
-- ---------------------------------------------------------------------------
alter table public.charges
  add constraint charges_plan_monthly_has_period
  check (
    charge_type <> 'plan_monthly'
    or (billing_period_start is not null and billing_period_end is not null)
  );
