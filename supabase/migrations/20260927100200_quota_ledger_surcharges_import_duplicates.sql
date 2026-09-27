-- ARGAMAN — the maintenance catalog, stage 2 (2026-09-27).
--
-- DECISIONS.md section 40. Owner instruction of 2026-09-27, part C:
--
--   1. actual time takes hours off the quota; the catalog hour is an estimate;
--   2. a quota ledger: balance per period, deduction by actual time;
--   3. a surcharge ("פתיחת סתימת צנרת", 400) is a separate charge, VAT on
--      top, only after the customer's recorded approval (who, when, how);
--   4. a duplicate import is a warning, and continuing is an explicit,
--      recorded decision;
--   5. the catalog links to the work: a ticket names its tier.
--
-- Nothing here edits a charge, a credit or an existing row's history.

-- ---------------------------------------------------------------------------
-- 5. A ticket names the tier of the catalog it is planned against.
-- ---------------------------------------------------------------------------
alter table public.tickets
  add column maintenance_tier_id uuid references public.maintenance_rate_tiers (id) on delete restrict;

comment on column public.tickets.maintenance_tier_id is
  'The catalog tier the work is planned against: an estimate for planning and pre-approval, never what is deducted (DECISIONS.md section 40).';

-- ---------------------------------------------------------------------------
-- 1-2. The quota ledger. One entry per completed visit: the actual time it
-- took, in the business month it started. Maintained by a trigger on visits
-- so every path that completes a visit (the API, the offline queue, a
-- fixture) writes it, and a visit whose completion is undone loses it.
--
-- The grant of a period is not stored: it is the plan in force (visits per
-- month times hours per visit), read by the service. Hours do not roll over
-- (a standing business rule), so each month stands alone.
-- ---------------------------------------------------------------------------
create table public.quota_ledger_entries (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites (id) on delete restrict,
  visit_id uuid not null references public.visits (id) on delete restrict,
  -- The first day of the business month the visit started in.
  period_start date not null,
  actual_start_at timestamptz not null,
  actual_end_at timestamptz not null,
  -- Whole minutes, rounded, from the visit's own actual times.
  minutes integer not null,
  recorded_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint quota_ledger_entries_minutes_non_negative check (minutes >= 0),
  constraint quota_ledger_entries_period_is_month_start check (extract(day from period_start) = 1),
  constraint quota_ledger_entries_one_per_visit unique (visit_id)
);

comment on table public.quota_ledger_entries is
  'The quota ledger: the actual time of every completed visit, per site and business month. Written by trigger from visits; the grant is the plan in force (DECISIONS.md section 40).';

create index quota_ledger_entries_site_period_idx
  on public.quota_ledger_entries (site_id, period_start);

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

create trigger visits_write_quota_ledger
  after insert or update of status, actual_start_at, actual_end_at, deleted_at, site_id
  on public.visits
  for each row execute function public.visits_write_quota_ledger();

-- Every visit already completed goes into the ledger it would have written.
insert into public.quota_ledger_entries
  (site_id, visit_id, period_start, actual_start_at, actual_end_at, minutes)
select v.site_id, v.id,
       date_trunc('month', v.actual_start_at at time zone 'Asia/Jerusalem')::date,
       v.actual_start_at, v.actual_end_at,
       round(extract(epoch from (v.actual_end_at - v.actual_start_at)) / 60.0)::integer
  from public.visits v
 where v.status = 'completed' and v.deleted_at is null
   and v.actual_start_at is not null and v.actual_end_at is not null
on conflict (visit_id) do nothing;

-- The ledger is the plan's balance: whoever reads site_plans reads it.
alter table public.quota_ledger_entries enable row level security;

create policy quota_ledger_entries_select_staff on public.quota_ledger_entries
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'office_staff'));

create policy quota_ledger_entries_select_account_owner on public.quota_ledger_entries
  for select to authenticated
  using (
    public.auth_is_account_owner()
    and quota_ledger_entries.site_id in (select public.auth_customer_site_ids())
  );

grant select on public.quota_ledger_entries to authenticated;

-- ---------------------------------------------------------------------------
-- 3. A surcharge, applied to a piece of work, approved by the customer
-- before the work, and only then charged.
-- ---------------------------------------------------------------------------
create table public.surcharge_applications (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites (id) on delete restrict,
  surcharge_id uuid not null references public.maintenance_surcharges (id) on delete restrict,
  ticket_id uuid references public.tickets (id) on delete restrict,
  visit_id uuid references public.visits (id) on delete restrict,
  sos_request_id uuid references public.sos_requests (id) on delete restrict,

  -- The catalog line as it stood when the surcharge was proposed: a later
  -- price change never reaches back into an approval.
  name text not null,
  amount numeric(12, 2) not null,

  status text not null default 'pending_approval',
  note text,
  requested_by_employee_id uuid not null references public.employees (id) on delete restrict,
  requested_at timestamptz not null default now(),

  -- The approval, recorded: who, when, and through which channel.
  decided_at timestamptz,
  approval_channel text,
  approved_by_customer_user_id uuid references public.customer_users (id) on delete restrict,
  approver_name text,
  recorded_by_employee_id uuid references public.employees (id) on delete restrict,
  decline_reason text,

  client_change_id uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint surcharge_applications_amount_positive check (amount > 0),
  constraint surcharge_applications_one_source check (
    (ticket_id is not null)::int + (visit_id is not null)::int + (sos_request_id is not null)::int = 1
  ),
  constraint surcharge_applications_status_valid check (
    status in ('pending_approval', 'approved', 'declined', 'cancelled')
  ),
  constraint surcharge_applications_channel_valid check (
    approval_channel is null
    or approval_channel in ('in_app', 'phone', 'whatsapp', 'email', 'in_person')
  ),
  -- No recorded approval, no approved status: who, when and how are all there.
  constraint surcharge_applications_decision_recorded check (
    status in ('pending_approval', 'cancelled')
    or (
      decided_at is not null
      and approval_channel is not null
      and (
        (approval_channel = 'in_app' and approved_by_customer_user_id is not null)
        or (
          approval_channel <> 'in_app'
          and recorded_by_employee_id is not null
          and length(btrim(coalesce(approver_name, ''))) > 0
        )
      )
    )
  )
);

comment on table public.surcharge_applications is
  'A catalog surcharge applied to one piece of work. Charged separately, VAT on top, only once the customer''s approval is recorded (DECISIONS.md section 40).';

create unique index surcharge_applications_client_change_id_unique
  on public.surcharge_applications (client_change_id) where client_change_id is not null;
create index surcharge_applications_site_idx on public.surcharge_applications (site_id, status);

create trigger surcharge_applications_set_updated_at
  before update on public.surcharge_applications
  for each row execute function public.set_updated_at();

/* The work belongs to the site the surcharge names: no cross-tenant surcharge. */
create or replace function public.surcharge_applications_same_site()
returns trigger
language plpgsql
as $$
declare
  source_site uuid;
begin
  if new.ticket_id is not null then
    select site_id into source_site from public.tickets where id = new.ticket_id;
  elsif new.visit_id is not null then
    select site_id into source_site from public.visits where id = new.visit_id;
  else
    select site_id into source_site from public.sos_requests where id = new.sos_request_id;
  end if;
  if source_site is distinct from new.site_id then
    raise exception 'A surcharge must name the site of the work it is applied to.'
      using errcode = 'raise_exception';
  end if;
  return new;
end;
$$;

create trigger surcharge_applications_same_site
  before insert or update of site_id, ticket_id, visit_id, sos_request_id
  on public.surcharge_applications
  for each row execute function public.surcharge_applications_same_site();

-- The same audience as the time overages the approval mirrors.
alter table public.surcharge_applications enable row level security;

create policy surcharge_applications_select_staff on public.surcharge_applications
  for select to authenticated
  using (
    public.auth_is_employee('owner_admin', 'office_staff')
    or surcharge_applications.requested_by_employee_id = public.auth_employee_id()
  );

create policy surcharge_applications_select_account_owner on public.surcharge_applications
  for select to authenticated
  using (
    public.auth_is_account_owner()
    and surcharge_applications.site_id in (select public.auth_customer_site_ids())
  );

grant select on public.surcharge_applications to authenticated;

-- A surcharge charge must point at an **approved** application: the database
-- refuses a charge for one that was never approved.
create or replace function public.enforce_charge_source()
returns trigger
language plpgsql
as $$
declare
  source_site_id uuid;
begin
  case new.charge_type
    when 'plan_monthly' then
      select site_id into source_site_id from public.site_plans where id = new.source_id;
    when 'sos' then
      select site_id into source_site_id from public.sos_requests where id = new.source_id;
    when 'overage' then
      select site_id into source_site_id from public.time_overages where id = new.source_id;
    when 'quote_work' then
      select site_id into source_site_id from public.quotes where id = new.source_id;
    when 'surcharge' then
      select site_id into source_site_id from public.surcharge_applications
       where id = new.source_id and status = 'approved';
  end case;

  if source_site_id is null then
    raise exception
      'Charge source not found: charge_type=% source_id=%', new.charge_type, new.source_id
      using errcode = 'foreign_key_violation';
  end if;

  if source_site_id <> new.site_id then
    raise exception
      'Charge site % does not match the site of its source (%).', new.site_id, source_site_id
      using errcode = 'raise_exception';
  end if;

  return new;
end;
$$;

drop index if exists public.charges_one_charge_per_source;
create unique index charges_one_charge_per_source
  on public.charges (charge_type, source_id)
  where charge_type in ('sos', 'overage', 'quote_work', 'surcharge') and replaces_charge_id is null;

-- ---------------------------------------------------------------------------
-- 4. Duplicate imports: warned about, and continuing is recorded.
-- ---------------------------------------------------------------------------
alter table public.excel_import_batches
  add column file_sha256 text,
  add column duplicate_of_batch_id uuid references public.excel_import_batches (id) on delete restrict,
  add column duplicate_confirmed_by_employee_id uuid references public.employees (id) on delete restrict,
  add column duplicate_confirmed_at timestamptz;

create index excel_import_batches_sha256_idx on public.excel_import_batches (file_sha256)
  where file_sha256 is not null;

alter table public.lead_import_runs
  add column file_sha256 text,
  add column duplicate_of_run_id uuid references public.lead_import_runs (id) on delete restrict,
  add column duplicate_confirmed_by_employee_id uuid references public.employees (id) on delete restrict,
  add column duplicate_confirmed_at timestamptz;

create index lead_import_runs_sha256_idx on public.lead_import_runs (file_sha256)
  where file_sha256 is not null;

comment on column public.excel_import_batches.duplicate_confirmed_at is
  'Set when someone imported a file identical to an earlier import after being warned: who and when (DECISIONS.md section 40).';
