-- ARGAMAN — the demonstration-data flag and the "show demo data" switch
-- (2026-09-27).
--
-- Owner decision 0.7 and part G.1: "הדגל מסמן ומסנן, לא מוחק" — every row of
-- the demonstration month carries a flag that one action filters out, and a
-- switch lets the owner see the system as a new customer sees it in their
-- first month. Production starts clean because it is a separate database;
-- this flag never deletes anything.
--
-- Structure only. The demonstration rows arrive in a later migration.

alter table public.customers add column is_demo boolean not null default false;
alter table public.sites add column is_demo boolean not null default false;
alter table public.site_plans add column is_demo boolean not null default false;
alter table public.site_contract_terms add column is_demo boolean not null default false;
alter table public.recurring_visit_patterns add column is_demo boolean not null default false;
alter table public.visits add column is_demo boolean not null default false;
alter table public.visit_assignments add column is_demo boolean not null default false;
alter table public.tickets add column is_demo boolean not null default false;
alter table public.ticket_status_history add column is_demo boolean not null default false;
alter table public.sos_requests add column is_demo boolean not null default false;
alter table public.sos_escalation_log add column is_demo boolean not null default false;
alter table public.time_overages add column is_demo boolean not null default false;
alter table public.overage_approvals add column is_demo boolean not null default false;
alter table public.quotes add column is_demo boolean not null default false;
alter table public.charges add column is_demo boolean not null default false;
alter table public.payments add column is_demo boolean not null default false;
alter table public.credit_notes add column is_demo boolean not null default false;
alter table public.expenses add column is_demo boolean not null default false;
alter table public.leads add column is_demo boolean not null default false;
alter table public.lead_activities add column is_demo boolean not null default false;
alter table public.surcharge_applications add column is_demo boolean not null default false;
alter table public.quota_ledger_entries add column is_demo boolean not null default false;

comment on column public.customers.is_demo is
  'Demonstration data (DECISIONS.md section 42): filtered out when the viewer turns "show demo data" off. Never deleted by the flag.';

-- The ledger entry of a demonstration visit is demonstration data too.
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
      (site_id, visit_id, period_start, actual_start_at, actual_end_at, minutes, is_demo)
    values (
      new.site_id,
      new.id,
      date_trunc('month', new.actual_start_at at time zone 'Asia/Jerusalem')::date,
      new.actual_start_at,
      new.actual_end_at,
      round(extract(epoch from (new.actual_end_at - new.actual_start_at)) / 60.0)::integer,
      new.is_demo
    )
    on conflict (visit_id) do update
      set site_id = excluded.site_id,
          period_start = excluded.period_start,
          actual_start_at = excluded.actual_start_at,
          actual_end_at = excluded.actual_end_at,
          minutes = excluded.minutes,
          is_demo = excluded.is_demo,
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

-- The switch: a personal preference of each employee, read with the actor on
-- every request. On by default, so nothing changes until somebody turns it off.
alter table public.employees add column show_demo_data boolean not null default true;

comment on column public.employees.show_demo_data is
  'The "הצג נתוני הדגמה" switch: when false, every list and summary this employee reads leaves demonstration rows out.';

-- The effective-expenses view (20260927200200) was expanded from e.* before
-- the flag existed; it is recreated so it carries the flag too.
create or replace view public.expenses_effective
with (security_invoker = true) as
select e.*
  from public.expenses e
 where e.deleted_at is null
   and not e.is_void
   and not exists (
     select 1 from public.expenses c
      where c.corrects_expense_id = e.id and c.deleted_at is null
   );

-- A row that belongs to demonstration data is demonstration data. The flag
-- follows the parent on insert, so what the system makes by itself from a
-- demonstration site stays filterable in the same one action: the nightly
-- roll's visits, the billing run's charges, a ticket somebody opens on the
-- site while showing it. Arguments are (parent table, column) pairs; the
-- first parent that is demonstration data marks the row. Insert only: an
-- existing row is never re-marked by this, and nothing is ever un-marked.
create or replace function public.inherit_demo_flag()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  i integer := 0;
  parent_id uuid;
  parent_is_demo boolean;
  row_json jsonb;
begin
  if new.is_demo then
    return new;
  end if;
  row_json := to_jsonb(new);
  while i + 1 < tg_nargs loop
    parent_id := (row_json ->> tg_argv[i + 1])::uuid;
    if parent_id is not null then
      execute format('select is_demo from public.%I where id = $1', tg_argv[i])
         into parent_is_demo
        using parent_id;
      if coalesce(parent_is_demo, false) then
        new.is_demo := true;
        return new;
      end if;
    end if;
    i := i + 2;
  end loop;
  return new;
end;
$$;

comment on function public.inherit_demo_flag() is
  'DECISIONS.md section 42: on insert, a row whose parent is demonstration data is marked is_demo too.';

create trigger sites_inherit_demo_flag before insert on public.sites
  for each row execute function public.inherit_demo_flag('customers', 'customer_id');
create trigger site_plans_inherit_demo_flag before insert on public.site_plans
  for each row execute function public.inherit_demo_flag('sites', 'site_id');
create trigger site_contract_terms_inherit_demo_flag before insert on public.site_contract_terms
  for each row execute function public.inherit_demo_flag('sites', 'site_id');
create trigger recurring_visit_patterns_inherit_demo_flag before insert on public.recurring_visit_patterns
  for each row execute function public.inherit_demo_flag('sites', 'site_id');
create trigger visits_inherit_demo_flag before insert on public.visits
  for each row execute function public.inherit_demo_flag('sites', 'site_id');
create trigger visit_assignments_inherit_demo_flag before insert on public.visit_assignments
  for each row execute function public.inherit_demo_flag('visits', 'visit_id');
create trigger tickets_inherit_demo_flag before insert on public.tickets
  for each row execute function public.inherit_demo_flag('sites', 'site_id');
create trigger ticket_status_history_inherit_demo_flag before insert on public.ticket_status_history
  for each row execute function public.inherit_demo_flag('tickets', 'ticket_id');
create trigger sos_requests_inherit_demo_flag before insert on public.sos_requests
  for each row execute function public.inherit_demo_flag('sites', 'site_id');
create trigger sos_escalation_log_inherit_demo_flag before insert on public.sos_escalation_log
  for each row execute function public.inherit_demo_flag('sos_requests', 'sos_request_id');
create trigger time_overages_inherit_demo_flag before insert on public.time_overages
  for each row execute function public.inherit_demo_flag('sites', 'site_id');
create trigger overage_approvals_inherit_demo_flag before insert on public.overage_approvals
  for each row execute function public.inherit_demo_flag('time_overages', 'time_overage_id');
create trigger quotes_inherit_demo_flag before insert on public.quotes
  for each row execute function public.inherit_demo_flag('sites', 'site_id', 'leads', 'lead_id');
create trigger charges_inherit_demo_flag before insert on public.charges
  for each row execute function public.inherit_demo_flag('sites', 'site_id');
create trigger payments_inherit_demo_flag before insert on public.payments
  for each row execute function public.inherit_demo_flag('charges', 'charge_id');
create trigger credit_notes_inherit_demo_flag before insert on public.credit_notes
  for each row execute function public.inherit_demo_flag('sites', 'site_id');
create trigger expenses_inherit_demo_flag before insert on public.expenses
  for each row execute function public.inherit_demo_flag('sites', 'site_id', 'customers', 'customer_id', 'visits', 'visit_id', 'expenses', 'corrects_expense_id');
create trigger lead_activities_inherit_demo_flag before insert on public.lead_activities
  for each row execute function public.inherit_demo_flag('leads', 'lead_id');
create trigger surcharge_applications_inherit_demo_flag before insert on public.surcharge_applications
  for each row execute function public.inherit_demo_flag('sites', 'site_id');
create trigger quota_ledger_entries_inherit_demo_flag before insert on public.quota_ledger_entries
  for each row execute function public.inherit_demo_flag('sites', 'site_id');
