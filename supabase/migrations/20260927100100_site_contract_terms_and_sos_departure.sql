-- ARGAMAN — a site's contract terms, the SOS commitment start, the departure
-- signature, and a charge that replaces a fully credited one (2026-09-27).
--
-- DECISIONS.md sections 32 (as amended), 37, 38 and 39. Owner instruction of
-- 2026-09-27, parts 0.1-0.4, A and B.
--
-- Nothing here reprices a charge, deletes a row, or touches a credit. The
-- existing SOS calls get their commitment start backfilled from the only
-- clock they ever had (requested_at), which is exactly what their arrival
-- target was computed from.

-- ---------------------------------------------------------------------------
-- The weekly service window, validated in the database.
--
-- A JSON array of exactly seven entries indexed by weekday, 0 = Sunday. Each
-- entry is null (closed that day) or {"open": "HH:MM", "close": "HH:MM"} with
-- open < close; close may be "24:00". Friday (index 5) must be null: Argaman
-- does not work on Friday at all, and the owner said that is not open to
-- discussion (DECISIONS.md section 37). At least one day must be open, or
-- no commitment could ever start.
-- ---------------------------------------------------------------------------
create or replace function public.service_schedule_is_valid(schedule jsonb)
returns boolean
language plpgsql
immutable
as $$
declare
  day_entry jsonb;
  open_text text;
  close_text text;
  open_days integer := 0;
  i integer;
begin
  if schedule is null then
    return true;
  end if;
  if jsonb_typeof(schedule) <> 'array' or jsonb_array_length(schedule) <> 7 then
    return false;
  end if;
  for i in 0..6 loop
    day_entry := schedule -> i;
    if day_entry is null or jsonb_typeof(day_entry) = 'null' then
      continue;
    end if;
    if i = 5 then
      return false;
    end if;
    if jsonb_typeof(day_entry) <> 'object' then
      return false;
    end if;
    open_text := day_entry ->> 'open';
    close_text := day_entry ->> 'close';
    if open_text is null or close_text is null then
      return false;
    end if;
    if open_text !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' then
      return false;
    end if;
    if close_text !~ '^(([01][0-9]|2[0-3]):[0-5][0-9]|24:00)$' then
      return false;
    end if;
    if open_text >= close_text then
      return false;
    end if;
    open_days := open_days + 1;
  end loop;
  return open_days > 0;
end;
$$;

comment on function public.service_schedule_is_valid(jsonb) is
  'A weekly service window: seven entries by weekday (0 = Sunday), each null or {open, close} as HH:MM with open < close. Friday is always closed (DECISIONS.md section 37).';

-- ---------------------------------------------------------------------------
-- site_contract_terms — the terms agreed with one site, versioned by date.
-- ---------------------------------------------------------------------------
create table public.site_contract_terms (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites (id) on delete restrict,

  -- Null: the default window (Sunday to Thursday, 07:00-21:00). Never "no
  -- window": an empty field means the price list, not zero.
  service_schedule jsonb,
  -- The site's window runs through the whole of each of its service days.
  night_coverage boolean not null default false,
  -- Null: the plan's SOS rate. An empty agreed rate is the price list, never 0.
  agreed_sos_rate numeric(12, 2),

  notes text,
  valid_from date not null,
  -- Null: the version in force now.
  valid_to date,
  change_reason text,
  created_by_employee_id uuid not null references public.employees (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint site_contract_terms_schedule_valid check (
    public.service_schedule_is_valid(service_schedule)
  ),
  constraint site_contract_terms_rate_positive check (
    agreed_sos_rate is null or agreed_sos_rate > 0
  ),
  constraint site_contract_terms_valid_range check (valid_to is null or valid_to > valid_from)
);

comment on table public.site_contract_terms is
  'The terms agreed with one site: weekly service window, night coverage, agreed SOS rate. Versioned like site_plans: a change inserts a new row and closes the previous one; a version is never edited in place. Management only (DECISIONS.md section 37).';

create trigger site_contract_terms_set_updated_at
  before update on public.site_contract_terms
  for each row execute function public.set_updated_at();

alter table public.site_contract_terms
  add constraint site_contract_terms_no_overlapping_versions
  exclude using gist (
    site_id with =,
    daterange(valid_from, valid_to, '[)') with &&
  );

create index site_contract_terms_site_idx on public.site_contract_terms (site_id, valid_from desc);

/*
 * A version's terms never change once written: what a call or a charge was
 * decided under must stay readable. The only update allowed is closing a
 * version (setting valid_to, and change_reason with it).
 */
create or replace function public.site_contract_terms_only_close()
returns trigger
language plpgsql
as $$
begin
  if new.site_id is distinct from old.site_id
     or new.service_schedule is distinct from old.service_schedule
     or new.night_coverage is distinct from old.night_coverage
     or new.agreed_sos_rate is distinct from old.agreed_sos_rate
     or new.notes is distinct from old.notes
     or new.valid_from is distinct from old.valid_from
     or new.created_by_employee_id is distinct from old.created_by_employee_id then
    raise exception 'A contract terms version is never edited in place; insert a new version.'
      using errcode = 'raise_exception';
  end if;
  return new;
end;
$$;

create trigger site_contract_terms_versions_are_immutable
  before update on public.site_contract_terms
  for each row execute function public.site_contract_terms_only_close();

create trigger site_contract_terms_no_delete
  before delete on public.site_contract_terms
  for each row execute function public.forbid_update_and_delete();

-- Management only, in the data layer as in the API (DECISIONS.md section 37).
alter table public.site_contract_terms enable row level security;

create policy site_contract_terms_select_owner_admin on public.site_contract_terms
  for select to authenticated
  using (public.auth_is_employee('owner_admin'));

grant select on public.site_contract_terms to authenticated;

-- ---------------------------------------------------------------------------
-- sos_requests — the commitment start, the terms snapshot, the departure,
-- and the management decision on a call closed without one.
-- ---------------------------------------------------------------------------
alter table public.sos_requests
  add column commitment_starts_at timestamptz,
  add column contract_terms_id uuid references public.site_contract_terms (id) on delete restrict,
  add column technician_departed_at timestamptz,
  add column departure_recorded_by_employee_id uuid references public.employees (id) on delete restrict,
  add column departure_source text,
  add column billing_waived_at timestamptz,
  add column billing_waived_by_employee_id uuid references public.employees (id) on delete restrict,
  add column billing_waive_reason text,
  add column sos_trigger_reason_id uuid references public.sos_trigger_reasons (id) on delete restrict;

-- Every call so far had its arrival target measured from requested_at.
update public.sos_requests set commitment_starts_at = requested_at where commitment_starts_at is null;

/*
 * A row written without a commitment start (a seed, a fixture, a direct SQL
 * insert) gets the only clock it can have: its request time. The API always
 * sets it from sosCommitmentStart (DECISIONS.md section 38), so this default
 * never overrides the site's window for a call opened through the service.
 */
create or replace function public.sos_requests_default_commitment_start()
returns trigger
language plpgsql
as $$
begin
  if new.commitment_starts_at is null then
    new.commitment_starts_at := new.requested_at;
  end if;
  return new;
end;
$$;

create trigger sos_requests_default_commitment_start
  before insert on public.sos_requests
  for each row execute function public.sos_requests_default_commitment_start();

alter table public.sos_requests
  alter column commitment_starts_at set not null,
  add constraint sos_requests_commitment_not_before_request check (
    commitment_starts_at >= requested_at
  ),
  add constraint sos_requests_departure_after_arrival check (
    technician_departed_at is null
    or (technician_arrived_at is not null and technician_departed_at >= technician_arrived_at)
  ),
  add constraint sos_requests_departure_source_valid check (
    (technician_departed_at is null and departure_source is null and departure_recorded_by_employee_id is null)
    or (
      technician_departed_at is not null
      and departure_source in ('technician', 'management')
      and departure_recorded_by_employee_id is not null
    )
  ),
  add constraint sos_requests_waiver_complete check (
    (billing_waived_at is null and billing_waived_by_employee_id is null and billing_waive_reason is null)
    or (
      billing_waived_at is not null
      and billing_waived_by_employee_id is not null
      and length(btrim(coalesce(billing_waive_reason, ''))) > 0
      and technician_departed_at is null
    )
  );

comment on column public.sos_requests.commitment_starts_at is
  'sosCommitmentStart(opened_at, site): the opening time if inside the site''s service window, otherwise the opening of its next window. arrival_target_at is this plus three hours (DECISIONS.md section 38).';
comment on column public.sos_requests.contract_terms_id is
  'The site''s contract terms version in force when the call was opened (a snapshot pointer; versions are immutable). Null when the site had none.';
comment on column public.sos_requests.technician_departed_at is
  'The departure the call is billed to (DECISIONS.md sections 32, 39): signed by the technician, or recorded by management deciding a call closed without one (departure_source).';
comment on column public.sos_requests.billing_waived_at is
  'Management decided not to bill a call closed without a departure, with a reason (DECISIONS.md section 39).';

-- ---------------------------------------------------------------------------
-- charges — a corrected charge names the fully credited one it replaces.
--
-- charges stays append-only in spirit: nothing here edits an amount. The one
-- charge per source rule now holds for original charges; a replacement is
-- unique per charge it replaces, and the service refuses one unless the
-- original is fully offset by credits (DECISIONS.md section 39).
-- ---------------------------------------------------------------------------
alter table public.charges
  add column replaces_charge_id uuid references public.charges (id) on delete restrict;

comment on column public.charges.replaces_charge_id is
  'The fully credited charge this one corrects. The original and its credit stay in history (DECISIONS.md section 39).';

drop index if exists public.charges_one_charge_per_source;
create unique index charges_one_charge_per_source
  on public.charges (charge_type, source_id)
  where charge_type in ('sos', 'overage', 'quote_work') and replaces_charge_id is null;

create unique index charges_one_replacement_per_charge
  on public.charges (replaces_charge_id)
  where replaces_charge_id is not null;
