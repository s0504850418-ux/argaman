-- rollback-of: 20260927440000_charges_one_plan_charge_per_month.sql
-- policy: reversible
-- refuses-when: two monthly plan charges of one site share a period start (the older key could not be built)
--
-- ARGAMAN - the down script of "one monthly plan charge per site per
-- calendar month" (2026-09-27, release gates item 14).
--
-- What it undoes: the unique index charges_one_plan_charge_per_month (keyed
-- on the calendar month of the period start) goes, and
-- charges_one_plan_charge_per_period comes back exactly as
-- 20260910090000_billing_idempotency.sql made it: unique on (site_id,
-- billing_period_start) for plan_monthly charges, with its comment.
--
-- What it loses: no row and no value. What it gives up is a guarantee: after
-- it, a second plan charge for a month that starts on a different day of the
-- same month is accepted again - the double billing the migration closed.
-- The billing run itself always starts a period on the 1st, so the run cannot
-- produce one; any other path could.
--
-- When it refuses, changing nothing: if two plan_monthly charges of one site
-- share a billing_period_start, the older unique index cannot be built. The
-- newer index makes that impossible while it stands, so this is a check
-- against a database that was changed by hand, and it names the site and the
-- date instead of failing on an index build.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

do $refuse$
declare
  clash record;
begin
  select site_id, billing_period_start, count(*) as n into clash
    from public.charges
   where charge_type = 'plan_monthly'
   group by site_id, billing_period_start
  having count(*) > 1
   limit 1;
  if found then
    raise exception
      'rollback of 20260927440000 refused: site % has % plan_monthly charges starting %; the older key (site_id, billing_period_start) would not allow them. Forward-fix.',
      clash.site_id, clash.n, clash.billing_period_start;
  end if;
end
$refuse$;

create unique index charges_one_plan_charge_per_period
  on public.charges (site_id, billing_period_start)
  where charge_type = 'plan_monthly';

comment on index public.charges_one_plan_charge_per_period is
  'A month is billed once per site. Keyed on the site, not the plan version, so a mid-month plan change cannot bill the month twice.';

drop index public.charges_one_plan_charge_per_month;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260927440000';
  end if;
end
$history$;
