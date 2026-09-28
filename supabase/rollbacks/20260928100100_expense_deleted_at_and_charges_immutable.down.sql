-- rollback-of: 20260928100100_expense_deleted_at_and_charges_immutable.sql
-- policy: reversible
--
-- ARGAMAN - the down script of the two immutability backstops the 2026-09-27
-- frozen-docs audit found missing.
--
-- What it undoes:
--
--   * expenses_values_are_immutable() goes back to its prior definition
--     (20260927200200_expense_corrections.sql), which did not include
--     deleted_at in the column list it protects - a soft delete of an
--     expense is no longer blocked by this trigger.
--   * charges_values_are_immutable (the trigger) and
--     charges_values_are_immutable() (the function) are dropped entirely -
--     the migration created both from nothing, so undoing it removes them
--     rather than restoring an earlier version.
--
-- What it loses: no row and no value - a trigger and a function hold no
-- data of their own. What it gives up is a guarantee: after it, a direct
-- write can set deleted_at on an expense without going through a
-- correction row, and any column of a charge (not only the three the
-- application already updates through finance.ts) can be edited in place.
--
-- Applying the migration again restores the stricter expenses function and
-- recreates the charges trigger and function.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

create or replace function public.expenses_values_are_immutable()
returns trigger
language plpgsql
as $$
begin
  if new.category_id is distinct from old.category_id
     or new.date is distinct from old.date
     or new.amount is distinct from old.amount
     or new.description is distinct from old.description
     or new.source is distinct from old.source
     or new.import_batch_id is distinct from old.import_batch_id
     or new.recorded_by_employee_id is distinct from old.recorded_by_employee_id
     or new.cost_class is distinct from old.cost_class
     or new.fixed_kind is distinct from old.fixed_kind
     or new.customer_id is distinct from old.customer_id
     or new.site_id is distinct from old.site_id
     or new.visit_id is distinct from old.visit_id
     or new.corrects_expense_id is distinct from old.corrects_expense_id
     or new.correction_reason is distinct from old.correction_reason
     or new.is_void is distinct from old.is_void then
    raise exception 'An expense is never edited in place; record a correction row instead.'
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

drop trigger if exists charges_values_are_immutable on public.charges;
drop function if exists public.charges_values_are_immutable();

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260928100100';
  end if;
end
$history$;
