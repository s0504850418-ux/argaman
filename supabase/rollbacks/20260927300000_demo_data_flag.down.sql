-- rollback-of: 20260927300000_demo_data_flag.sql
-- policy: reversible
-- loses-column: public.employees.show_demo_data
-- refuses-when: any row is still marked is_demo
--
-- ARGAMAN - the down script of the demonstration-data flag (2026-09-27).
--
-- What it undoes, exactly: the is_demo column on the twenty-two tables, the
-- employees' "show demo data" switch, the inherit_demo_flag() function and
-- its twenty triggers; the quota-ledger trigger function goes back to the
-- body of 20260927100200 and the expenses_effective view to the column list
-- of 20260927200200 (its comment and its grant come back with it).
--
-- What survives: every row of every table. The one value lost is each
-- employee's switch, which comes back switched on (its default) when the
-- migration is applied again.
--
-- When it refuses, changing nothing: while any row is still marked is_demo.
-- Dropping the flag would turn demonstration rows into rows that look real,
-- which is the one thing the flag exists to prevent (DECISIONS.md section
-- 42). Roll the demonstration month back first (its own down script), or
-- forward-fix.
--
-- Order of operations for a person doing this on a hosted project
-- (docs/RELEASE.md section 3.7): the code that reads is_demo goes first - the
-- previous release of the functions and the web app - then this script, then
-- the migration file leaves the branch, or the next `supabase db push`
-- applies it again. The script removes its own row from
-- supabase_migrations.schema_migrations so the CLI's history agrees.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

do $refuse$
declare
  flagged constant text[] := array[
    'customers', 'sites', 'site_plans', 'site_contract_terms', 'recurring_visit_patterns',
    'visits', 'visit_assignments', 'tickets', 'ticket_status_history', 'sos_requests',
    'sos_escalation_log', 'time_overages', 'overage_approvals', 'quotes', 'charges',
    'payments', 'credit_notes', 'expenses', 'leads', 'lead_activities',
    'surcharge_applications', 'quota_ledger_entries'];
  t text;
  marked boolean;
begin
  foreach t in array flagged loop
    execute format('select exists (select 1 from public.%I where is_demo)', t) into marked;
    if marked then
      raise exception
        'rollback of 20260927300000 refused: public.% still has rows marked is_demo; dropping the flag would make demonstration rows look real. Roll back 20260927300100 first, or forward-fix.',
        t;
    end if;
  end loop;
end
$refuse$;

drop trigger sites_inherit_demo_flag on public.sites;
drop trigger site_plans_inherit_demo_flag on public.site_plans;
drop trigger site_contract_terms_inherit_demo_flag on public.site_contract_terms;
drop trigger recurring_visit_patterns_inherit_demo_flag on public.recurring_visit_patterns;
drop trigger visits_inherit_demo_flag on public.visits;
drop trigger visit_assignments_inherit_demo_flag on public.visit_assignments;
drop trigger tickets_inherit_demo_flag on public.tickets;
drop trigger ticket_status_history_inherit_demo_flag on public.ticket_status_history;
drop trigger sos_requests_inherit_demo_flag on public.sos_requests;
drop trigger sos_escalation_log_inherit_demo_flag on public.sos_escalation_log;
drop trigger time_overages_inherit_demo_flag on public.time_overages;
drop trigger overage_approvals_inherit_demo_flag on public.overage_approvals;
drop trigger quotes_inherit_demo_flag on public.quotes;
drop trigger charges_inherit_demo_flag on public.charges;
drop trigger payments_inherit_demo_flag on public.payments;
drop trigger credit_notes_inherit_demo_flag on public.credit_notes;
drop trigger expenses_inherit_demo_flag on public.expenses;
drop trigger lead_activities_inherit_demo_flag on public.lead_activities;
drop trigger surcharge_applications_inherit_demo_flag on public.surcharge_applications;
drop trigger quota_ledger_entries_inherit_demo_flag on public.quota_ledger_entries;

drop function public.inherit_demo_flag();

-- The ledger trigger function as 20260927100200 wrote it: no is_demo.
create or replace function public.visits_write_quota_ledger()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'completed'
     and new.deleted_at is null
     and new.actual_start_at is not null
     and new.actual_end_at is not null then
    insert into public.quota_ledger_entries
      (site_id, visit_id, period_start, actual_start_at, actual_end_at, minutes)
    values (
      new.site_id,
      new.id,
      date_trunc('month', new.actual_start_at at time zone 'Asia/Jerusalem')::date,
      new.actual_start_at,
      new.actual_end_at,
      round(extract(epoch from (new.actual_end_at - new.actual_start_at)) / 60.0)::integer
    )
    on conflict (visit_id) do update
      set site_id = excluded.site_id,
          period_start = excluded.period_start,
          actual_start_at = excluded.actual_start_at,
          actual_end_at = excluded.actual_end_at,
          minutes = excluded.minutes,
          updated_at = now()
      where quota_ledger_entries.minutes is distinct from excluded.minutes
         or quota_ledger_entries.period_start is distinct from excluded.period_start
         or quota_ledger_entries.site_id is distinct from excluded.site_id;
  else
    delete from public.quota_ledger_entries where visit_id = new.id;
  end if;
  return new;
end;
$$;

-- The view expands e.* when it is created, so it holds expenses.is_demo: it
-- goes before the column and comes back after it, as 20260927200200 made it.
drop view public.expenses_effective;

alter table public.customers drop column is_demo;
alter table public.sites drop column is_demo;
alter table public.site_plans drop column is_demo;
alter table public.site_contract_terms drop column is_demo;
alter table public.recurring_visit_patterns drop column is_demo;
alter table public.visits drop column is_demo;
alter table public.visit_assignments drop column is_demo;
alter table public.tickets drop column is_demo;
alter table public.ticket_status_history drop column is_demo;
alter table public.sos_requests drop column is_demo;
alter table public.sos_escalation_log drop column is_demo;
alter table public.time_overages drop column is_demo;
alter table public.overage_approvals drop column is_demo;
alter table public.quotes drop column is_demo;
alter table public.charges drop column is_demo;
alter table public.payments drop column is_demo;
alter table public.credit_notes drop column is_demo;
alter table public.expenses drop column is_demo;
alter table public.leads drop column is_demo;
alter table public.lead_activities drop column is_demo;
alter table public.surcharge_applications drop column is_demo;
alter table public.quota_ledger_entries drop column is_demo;

alter table public.employees drop column show_demo_data;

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

-- The CLI's own record, where there is one (a hosted project, or a copy of
-- one); a test database has no such schema.
do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260927300000';
  end if;
end
$history$;
