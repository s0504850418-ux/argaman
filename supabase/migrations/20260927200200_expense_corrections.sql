-- ARGAMAN — correcting an expense by a correction row (2026-09-27).
--
-- Owner instruction, 2026-09-27 (before part G): an expense recorded wrongly
-- must not stay wrong forever, and the cash flow must not be computed on it.
-- "Not an edit and not a delete — a correction row: it cancels the original and
-- replaces it, with a reason, with who corrected and when, and both rows stay
-- in history. The same semantics as a credit against a charge." Who: the
-- person who recorded an expense may correct their own; the owner, any.
-- Payroll: the owner only, like the rest of that category.
--
-- DECISIONS.md section 41 (as amended). Nothing here changes an existing row.

alter table public.expenses
  add column corrects_expense_id uuid references public.expenses (id) on delete restrict,
  add column correction_reason text,
  -- A correction that cancels the original without replacing it.
  add column is_void boolean not null default false;

comment on column public.expenses.corrects_expense_id is
  'The expense this row corrects. The original stays, superseded; only the latest row of a chain counts (DECISIONS.md section 41).';
comment on column public.expenses.is_void is
  'A correction that cancels the original and replaces it with nothing. Its amount is zero and it counts in no total.';

-- A row is corrected at most once; a later correction corrects the correction.
create unique index expenses_one_correction_per_row
  on public.expenses (corrects_expense_id)
  where corrects_expense_id is not null;

alter table public.expenses
  add constraint expenses_correction_has_reason check (
    (corrects_expense_id is null and correction_reason is null)
    or (corrects_expense_id is not null and length(btrim(coalesce(correction_reason, ''))) > 0)
  ),
  add constraint expenses_void_is_a_correction check (
    not is_void or (corrects_expense_id is not null and amount = 0)
  ),
  add constraint expenses_correction_is_manual check (
    corrects_expense_id is null or source = 'manual'
  );

/*
 * Who may correct what, on every connection — the server's included:
 *   * the original must exist, be live, not be corrected already and not be a
 *     cancellation (a cancelled expense stays cancelled; a new one is recorded);
 *   * owner_admin may correct any row;
 *   * anybody else only a row they recorded themselves, and never payroll
 *     (the payroll trigger also refuses a correction *into* payroll).
 */
create or replace function public.expenses_correction_rules()
returns trigger
language plpgsql
as $$
declare
  original public.expenses%rowtype;
  corrector_role public.employee_role;
begin
  if new.corrects_expense_id is null then
    return new;
  end if;

  select * into original from public.expenses where id = new.corrects_expense_id;
  if not found or original.deleted_at is not null then
    raise exception 'The expense being corrected does not exist.'
      using errcode = 'foreign_key_violation';
  end if;
  if original.is_void then
    raise exception 'A cancelled expense stays cancelled; record a new expense instead.'
      using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.expenses where corrects_expense_id = original.id) then
    raise exception 'This expense was already corrected; correct the latest row instead.'
      using errcode = 'unique_violation';
  end if;

  select role into corrector_role from public.employees where id = new.recorded_by_employee_id;
  if corrector_role is distinct from 'owner_admin' then
    if original.recorded_by_employee_id is distinct from new.recorded_by_employee_id then
      raise exception 'Only the person who recorded an expense, or the owner, may correct it.'
        using errcode = 'insufficient_privilege';
    end if;
    if public.expense_category_is_payroll(original.category_id) then
      raise exception 'A payroll expense is corrected by the owner only.'
        using errcode = 'insufficient_privilege';
    end if;
  end if;
  return new;
end;
$$;

create trigger expenses_correction_rules
  before insert on public.expenses
  for each row execute function public.expenses_correction_rules();

/*
 * No expense is edited in place: a correction is a new row. The trigger name
 * sorts after the payroll trigger's, so an attempt to move a row into payroll
 * is still answered by that rule first.
 */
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

create trigger expenses_values_are_immutable
  before update on public.expenses
  for each row execute function public.expenses_values_are_immutable();

/*
 * The expenses that count: live, not a cancellation, and not superseded by a
 * correction. Every total, the cash flow and the technician hour cost read
 * this, so a corrected row never counts twice and a wrong one never counts at
 * all. security_invoker: a direct reader sees it through the table's RLS.
 */
create view public.expenses_effective
with (security_invoker = true) as
select e.*
  from public.expenses e
 where e.deleted_at is null
   and not e.is_void
   and not exists (
     select 1 from public.expenses c
      where c.corrects_expense_id = e.id and c.deleted_at is null
   );

comment on view public.expenses_effective is
  'The expenses that count: live, not cancelled, not superseded by a correction (DECISIONS.md section 41).';

grant select on public.expenses_effective to authenticated;
