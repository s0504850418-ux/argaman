-- ARGAMAN - expenses: open entry, closed financial view (owner instruction
-- 2026-09-27, part D; DECISIONS.md section 41).
--
--   1. Every expense carries a cost classification, required:
--        direct - belongs to a job (parts, a subcontractor)
--        fixed  - belongs to no customer, and is then either
--                 field_crew (technician pay, vehicle, fuel, equipment) or
--                 overhead   (office pay, rent, communications).
--      A category carries the default the entry form preselects.
--   2. A direct expense may be attributed to a customer, a site or a visit.
--      A trigger keeps the three consistent and fills the parents from the
--      child.
--   3. The payroll category is closed to the office in the database, not only
--      in the API: RLS hides it from office_staff, and a trigger refuses a
--      payroll row recorded by anybody but owner_admin - on every path,
--      including the server's privileged connection, which RLS does not see.
--   4. The ready categories the owner listed, each with its default.
--
-- Nothing here deletes a row. Existing expenses are classified from their
-- category's default; a category matching none of the ready names defaults
-- to fixed / overhead ("other"), and the migration names each one in a
-- NOTICE so the backfill is never silent.

-- ---------------------------------------------------------------------------
-- The two vocabularies.
-- ---------------------------------------------------------------------------
create type public.expense_cost_class as enum ('direct', 'fixed');
create type public.expense_fixed_kind as enum ('field_crew', 'overhead');

comment on type public.expense_cost_class is
  'direct: belongs to a job (parts, subcontractor). fixed: belongs to no customer (pay, rent, insurance). DECISIONS.md section 41.';
comment on type public.expense_fixed_kind is
  'The second mark on a fixed cost. field_crew: technician pay, vehicle, fuel, equipment. overhead: office pay, rent, communications.';

-- ---------------------------------------------------------------------------
-- Categories: a default classification, and the payroll flag.
-- ---------------------------------------------------------------------------
alter table public.expense_categories
  add column default_cost_class public.expense_cost_class,
  add column default_fixed_kind public.expense_fixed_kind,
  add column is_payroll boolean not null default false;

comment on column public.expense_categories.is_payroll is
  'Payroll: personal information about employees. Invisible to office_staff in RLS and in the API; only owner_admin may record into it (trigger on expenses). Once set it is never cleared.';

-- The ready categories. An existing category of the same name (not deleted)
-- keeps its row and only gains the defaults and the payroll flag where it had
-- none; a missing one is created.
create temporary table ready_expense_categories (
  name text primary key,
  cost_class public.expense_cost_class not null,
  fixed_kind public.expense_fixed_kind,
  is_payroll boolean not null
);

insert into ready_expense_categories (name, cost_class, fixed_kind, is_payroll) values
  ('שכר', 'fixed', 'field_crew', true),
  ('שכירות', 'fixed', 'overhead', false),
  ('ביטוח', 'fixed', 'overhead', false),
  ('רכב ודלק', 'fixed', 'field_crew', false),
  ('חלקים וחומרים', 'direct', null, false),
  ('קבלני משנה', 'direct', null, false),
  ('ציוד', 'fixed', 'field_crew', false),
  ('תקשורת', 'fixed', 'overhead', false),
  ('אחר', 'fixed', 'overhead', false);

update public.expense_categories c
   set default_cost_class = coalesce(c.default_cost_class, r.cost_class),
       default_fixed_kind = case
                              when c.default_cost_class is null then r.fixed_kind
                              else c.default_fixed_kind
                            end,
       is_payroll = c.is_payroll or r.is_payroll
  from ready_expense_categories r
 where lower(btrim(c.name)) = lower(btrim(r.name))
   and c.deleted_at is null;

insert into public.expense_categories (name, default_cost_class, default_fixed_kind, is_payroll)
select r.name, r.cost_class, r.fixed_kind, r.is_payroll
  from ready_expense_categories r
 where not exists (
   select 1 from public.expense_categories c
    where lower(btrim(c.name)) = lower(btrim(r.name))
      and c.deleted_at is null
 );

-- Every other category - including retired and deleted ones - defaults to
-- fixed / overhead, which is what "other" is. Named in the log, not hidden.
do $$
declare
  backfilled record;
begin
  for backfilled in
    select name from public.expense_categories where default_cost_class is null order by name
  loop
    raise notice 'expense category "%" matches no ready category: default set to fixed / overhead', backfilled.name;
  end loop;
end
$$;

update public.expense_categories
   set default_cost_class = 'fixed',
       default_fixed_kind = 'overhead'
 where default_cost_class is null;

drop table ready_expense_categories;

alter table public.expense_categories
  alter column default_cost_class set not null,
  -- A category created with nothing but a name is "other": fixed, overhead.
  alter column default_cost_class set default 'fixed',
  alter column default_fixed_kind set default 'overhead',
  add constraint expense_categories_fixed_kind_iff_fixed check (
    (default_cost_class = 'fixed') = (default_fixed_kind is not null)
  );

/*
 * "Blocked for the office completely." A payroll category never becomes an
 * ordinary one again: clearing the flag would hand the office every salary
 * row recorded under it. Setting it is allowed; clearing it is refused, by
 * every connection.
 */
create or replace function public.expense_categories_payroll_is_permanent()
returns trigger
language plpgsql
as $$
begin
  if old.is_payroll and not new.is_payroll then
    raise exception 'A payroll expense category stays payroll: its rows are closed to the office.'
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

create trigger expense_categories_payroll_is_permanent
  before update of is_payroll on public.expense_categories
  for each row execute function public.expense_categories_payroll_is_permanent();

-- ---------------------------------------------------------------------------
-- Expenses: the classification, and the attribution of a direct cost.
-- ---------------------------------------------------------------------------
alter table public.expenses
  add column cost_class public.expense_cost_class,
  add column fixed_kind public.expense_fixed_kind,
  add column customer_id uuid references public.customers (id) on delete restrict,
  add column site_id uuid references public.sites (id) on delete restrict,
  add column visit_id uuid references public.visits (id) on delete restrict;

comment on column public.expenses.cost_class is
  'Required. Preselected from the category default, changeable on the row (DECISIONS.md section 41).';
comment on column public.expenses.fixed_kind is
  'field_crew or overhead; present exactly when cost_class is fixed.';
comment on column public.expenses.customer_id is
  'Optional attribution of a direct cost. Filled from the site when only the site or the visit is given.';

-- Existing rows take their category's default.
update public.expenses e
   set cost_class = c.default_cost_class,
       fixed_kind = c.default_fixed_kind
  from public.expense_categories c
 where c.id = e.category_id;

alter table public.expenses
  alter column cost_class set not null,
  add constraint expenses_fixed_kind_iff_fixed check (
    (cost_class = 'fixed') = (fixed_kind is not null)
  ),
  add constraint expenses_attribution_only_direct check (
    cost_class = 'direct' or (customer_id is null and site_id is null and visit_id is null)
  );

create index expenses_customer_idx on public.expenses (customer_id) where customer_id is not null;
create index expenses_site_idx on public.expenses (site_id) where site_id is not null;
create index expenses_visit_idx on public.expenses (visit_id) where visit_id is not null;
-- The technician hour cost sums field-crew costs by date.
create index expenses_class_date_idx on public.expenses (cost_class, fixed_kind, date)
  where deleted_at is null;

/*
 * The attribution is one chain - visit -> site -> customer - and is kept
 * consistent here rather than trusted from the caller: a visit names its
 * site, a site names its customer, and whatever the caller left out is filled
 * in from the child. A parent that contradicts its child is refused.
 */
create or replace function public.expenses_attribution_consistent()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  parent uuid;
begin
  if new.visit_id is not null then
    select v.site_id into parent from public.visits v where v.id = new.visit_id;
    if not found then
      raise exception 'expenses.visit_id names no visit' using errcode = 'foreign_key_violation';
    end if;
    if new.site_id is null then
      new.site_id := parent;
    elsif new.site_id <> parent then
      raise exception 'The visit belongs to another site than the expense names.'
        using errcode = 'check_violation';
    end if;
  end if;

  if new.site_id is not null then
    select s.customer_id into parent from public.sites s where s.id = new.site_id;
    if not found then
      raise exception 'expenses.site_id names no site' using errcode = 'foreign_key_violation';
    end if;
    if new.customer_id is null then
      new.customer_id := parent;
    elsif new.customer_id <> parent then
      raise exception 'The site belongs to another customer than the expense names.'
        using errcode = 'check_violation';
    end if;
  end if;

  return new;
end;
$$;

create trigger expenses_attribution_consistent
  before insert or update of customer_id, site_id, visit_id on public.expenses
  for each row execute function public.expenses_attribution_consistent();

/*
 * Payroll is recorded by management alone - on every path.
 *
 * The API refuses the office a payroll category before it gets here, and RLS
 * hides payroll rows from a direct read. Neither covers a write through the
 * server's privileged connection, which bypasses RLS by design. This does:
 * whoever connects, a payroll row whose recorder is not owner_admin is
 * refused.
 */
create or replace function public.expenses_payroll_recorded_by_owner()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if exists (
    select 1 from public.expense_categories c
     where c.id = new.category_id and c.is_payroll
  ) and not exists (
    select 1 from public.employees e
     where e.id = new.recorded_by_employee_id and e.role = 'owner_admin'
  ) then
    raise exception 'A payroll expense is recorded by owner_admin only.'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;

create trigger expenses_payroll_recorded_by_owner
  before insert or update of category_id, recorded_by_employee_id on public.expenses
  for each row execute function public.expenses_payroll_recorded_by_owner();

-- ---------------------------------------------------------------------------
-- RLS: the office reads expenses and categories, never payroll.
--
-- The owner-only SELECT policies of 20260909101100_rls_policies.sql stay as
-- they are; these add the office, narrowed to rows outside payroll. Writes
-- remain the service layer's alone - no INSERT, UPDATE or DELETE policy for
-- any client role.
-- ---------------------------------------------------------------------------

/*
 * Security definer so the policy on expenses does not depend on what the
 * caller may read of expense_categories; an unknown category counts as
 * payroll, so a policy built on it fails closed.
 */
create or replace function public.expense_category_is_payroll(category uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select c.is_payroll from public.expense_categories c where c.id = category),
    true
  )
$$;

comment on function public.expense_category_is_payroll(uuid) is
  'True for a payroll category, and for a category that does not exist, so a policy built on it fails closed.';

grant execute on function public.expense_category_is_payroll(uuid) to authenticated;

create policy expenses_select_office_staff_not_payroll on public.expenses
  for select to authenticated
  using (
    public.auth_is_employee('office_staff')
    and not public.expense_category_is_payroll(expenses.category_id)
  );

create policy expense_categories_select_office_staff_not_payroll on public.expense_categories
  for select to authenticated
  using (
    public.auth_is_employee('office_staff')
    and not expense_categories.is_payroll
  );
