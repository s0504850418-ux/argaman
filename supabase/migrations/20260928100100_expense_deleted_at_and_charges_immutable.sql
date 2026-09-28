-- ARGAMAN - two more database backstops the 2026-09-27 frozen-docs audit
-- found missing, both owner-approved the same day.

-- 1. expenses_values_are_immutable did not cover deleted_at.
--
-- DECISIONS.md section 41 item 10 says a wrong expense is corrected, "not
-- deleted" -- but the trigger's column list (20260927200200_expense_corrections.sql)
-- never included deleted_at, so a soft delete could bypass the correction
-- mechanism entirely without the trigger objecting. Nothing in the
-- application issues such an update today; this closes the path before
-- anything ever needs to use it. Every other column stays exactly as it was.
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
     or new.is_void is distinct from old.is_void
     or new.deleted_at is distinct from old.deleted_at then
    raise exception 'An expense is never edited in place; record a correction row instead.'
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

-- 2. charges gets the same backstop expenses already has.
--
-- "charges append-only" is written in ERD.md (the ledger, "always a
-- snapshot, never a live pointer") and in STATE_MACHINES.md section 6, and
-- the owner's rule for correcting a charge is literal: a correction is
-- always a new, replacing charge (`replaces_charge_id`, billing-service.ts),
-- never an edit of the original's amount -- on an unpaid charge exactly as
-- much as on a paid one. Nothing in the application updates these columns;
-- the only existing update (finance.ts, marking a charge paid) touches
-- status, paid_at and payment_method alone, so those three (plus the
-- ordinary updated_at housekeeping column) are the only ones this trigger
-- lets change.
create or replace function public.charges_values_are_immutable()
returns trigger
language plpgsql
as $$
begin
  if new.site_id is distinct from old.site_id
     or new.charge_type is distinct from old.charge_type
     or new.source_id is distinct from old.source_id
     or new.amount is distinct from old.amount
     or new.vat_amount is distinct from old.vat_amount
     or new.plan_snapshot is distinct from old.plan_snapshot
     or new.description is distinct from old.description
     or new.billing_period_start is distinct from old.billing_period_start
     or new.billing_period_end is distinct from old.billing_period_end
     or new.client_change_id is distinct from old.client_change_id
     or new.replaces_charge_id is distinct from old.replaces_charge_id
     or new.is_demo is distinct from old.is_demo then
    raise exception 'A charge is never edited in place; a correction replaces it with a new charge.'
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

create trigger charges_values_are_immutable
  before update on public.charges
  for each row execute function public.charges_values_are_immutable();
