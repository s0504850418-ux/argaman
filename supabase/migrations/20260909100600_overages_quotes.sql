-- ARGAMAN — time overages, their approvals, and quotes. ERD.md section 7.

create table public.time_overages (
  id uuid primary key default gen_random_uuid(),

  -- Exactly one source. An overage always comes from a specific piece of work.
  visit_id uuid references public.visits (id) on delete restrict,
  ticket_id uuid references public.tickets (id) on delete restrict,
  sos_request_id uuid references public.sos_requests (id) on delete restrict,

  -- Denormalised from the source so RLS and finance queries resolve the tenant
  -- in one hop instead of a three-way branch through nullable foreign keys.
  -- Kept honest by a trigger rather than trusted from the caller.
  site_id uuid not null references public.sites (id) on delete restrict,

  estimated_extra_minutes integer not null,
  estimated_extra_cost numeric(12, 2) not null,

  status public.overage_status not null default 'pending_customer_approval',
  -- Free text entered by the technician.
  reason text not null,

  /*
   * True when the extra time fell inside the twenty-minute tolerance and is
   * therefore not an overage at all. Recorded rather than discarded, so the
   * pattern stays visible to management.
   */
  tolerance_applied boolean not null default false,

  /*
   * Set when stopping work would have been unsafe and the technician
   * proceeded before approval. It does not skip approval: the request still
   * has to reach management_reviewed (STATE_MACHINES.md section 4).
   */
  emergency_proceed boolean not null default false,

  created_by_employee_id uuid not null references public.employees (id) on delete restrict,
  management_reviewed_by_employee_id uuid references public.employees (id) on delete restrict,
  management_reviewed_at timestamptz,

  client_change_id uuid,
  version integer not null default 1,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint time_overages_exactly_one_source check (
    (visit_id is not null)::int + (ticket_id is not null)::int
    + (sos_request_id is not null)::int = 1
  ),
  constraint time_overages_minutes_positive check (estimated_extra_minutes > 0),
  constraint time_overages_cost_non_negative check (estimated_extra_cost >= 0),
  constraint time_overages_reason_not_blank check (length(btrim(reason)) > 0),
  constraint time_overages_reviewed_has_reviewer check (
    status <> 'management_reviewed'
    or (management_reviewed_by_employee_id is not null and management_reviewed_at is not null)
  ),
  constraint time_overages_version_positive check (version >= 1)
);

comment on table public.time_overages is
  'Extra time beyond the plan. No overage becomes a charge without reaching management_reviewed.';
comment on column public.time_overages.tolerance_applied is
  'Marks extra time inside the twenty-minute tolerance, which is not billable. Recorded rather than dropped so the pattern stays visible.';
comment on column public.time_overages.emergency_proceed is
  'The technician could not safely stop and proceeded before approval. Still requires management sign-off.';

create trigger time_overages_set_updated_at
  before update on public.time_overages
  for each row execute function public.set_updated_at();

create trigger time_overages_bump_version
  before update on public.time_overages
  for each row execute function public.bump_version();

create trigger time_overages_terminal_status
  before update on public.time_overages
  for each row execute function public.forbid_terminal_status_change(
    '{rejected,management_reviewed}', 'status'
  );

create index time_overages_site_id_idx on public.time_overages (site_id);
create index time_overages_status_idx on public.time_overages (status);
create index time_overages_pending_idx on public.time_overages (created_at)
  where status in ('pending_customer_approval', 'pending_manual_approval');
create index time_overages_visit_id_idx on public.time_overages (visit_id)
  where visit_id is not null;
create index time_overages_ticket_id_idx on public.time_overages (ticket_id)
  where ticket_id is not null;
create index time_overages_sos_request_id_idx on public.time_overages (sos_request_id)
  where sos_request_id is not null;
create unique index time_overages_client_change_id_unique on public.time_overages (client_change_id)
  where client_change_id is not null;

/*
 * Keeps the denormalised site_id equal to the site of whichever source the
 * overage came from. Without this, a wrong or stale site_id would silently
 * move an overage — and the charge derived from it — into another tenant.
 */
create or replace function public.enforce_time_overage_site()
returns trigger
language plpgsql
as $$
declare
  resolved_site_id uuid;
begin
  -- No source at all is the exactly-one CHECK constraint speaking, not this
  -- trigger. Returning early keeps that error message precise.
  if new.visit_id is null and new.ticket_id is null and new.sos_request_id is null then
    return new;
  end if;

  if new.visit_id is not null then
    select site_id into resolved_site_id from public.visits where id = new.visit_id;
  elsif new.ticket_id is not null then
    select site_id into resolved_site_id from public.tickets where id = new.ticket_id;
  else
    select site_id into resolved_site_id from public.sos_requests where id = new.sos_request_id;
  end if;

  if resolved_site_id is null then
    raise exception 'time_overages source row not found' using errcode = 'foreign_key_violation';
  end if;

  new.site_id := resolved_site_id;
  return new;
end;
$$;

create trigger time_overages_resolve_site
  before insert or update on public.time_overages
  for each row execute function public.enforce_time_overage_site();

-- ---------------------------------------------------------------------------
-- overage_approvals — append-only audit of the approval decision itself.
-- ---------------------------------------------------------------------------
create table public.overage_approvals (
  id uuid primary key default gen_random_uuid(),
  time_overage_id uuid not null references public.time_overages (id) on delete restrict,
  approval_channel public.approval_channel not null,
  approved_by_customer_user_id uuid references public.customer_users (id) on delete restrict,
  -- Office staff only. A technician may never record a manual approval for
  -- work they themselves performed.
  approved_by_employee_id uuid references public.employees (id) on delete restrict,
  decision public.approval_decision not null,
  -- Snapshot. The rate that applied at the moment of the decision, so a later
  -- price change cannot rewrite what was agreed.
  rate_at_time_of_approval numeric(12, 2) not null,
  note text,
  decided_at timestamptz not null default now(),
  created_at timestamptz not null default now(),

  constraint overage_approvals_exactly_one_approver check (
    (approved_by_customer_user_id is not null)::int
    + (approved_by_employee_id is not null)::int = 1
  ),
  constraint overage_approvals_channel_matches_approver check (
    (approval_channel = 'customer_digital' and approved_by_customer_user_id is not null)
    or (approval_channel = 'manual_by_staff' and approved_by_employee_id is not null)
  ),
  constraint overage_approvals_rate_non_negative check (rate_at_time_of_approval >= 0)
);

comment on table public.overage_approvals is
  'Append-only record of who approved or rejected an overage, through which channel, and at what rate.';

create trigger overage_approvals_append_only
  before update or delete on public.overage_approvals
  for each row execute function public.forbid_update_and_delete();

create index overage_approvals_overage_idx
  on public.overage_approvals (time_overage_id, decided_at desc);

-- ---------------------------------------------------------------------------
-- quotes
--
-- The system never negotiates or digitally approves a quote: deals close by
-- phone or WhatsApp and are recorded afterwards. What the system does enforce
-- is that a non-standard price carries a management approval before it can be
-- recorded as closed.
-- ---------------------------------------------------------------------------
create table public.quotes (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites (id) on delete restrict,
  source public.quote_source not null,
  description text not null,

  -- True means standard pricing and no management approval needed.
  is_standard boolean not null default true,
  management_approved_by uuid references public.employees (id) on delete restrict,
  management_approved_at timestamptz,

  -- Per business decision the deal itself is closed outside the system.
  closed_outside_system boolean not null default true,
  closed_by_employee_id uuid references public.employees (id) on delete restrict,
  closed_at timestamptz,

  outcome public.quote_outcome not null default 'pending',
  agreed_price numeric(12, 2),

  created_by_employee_id uuid not null references public.employees (id) on delete restrict,
  client_change_id uuid,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,

  constraint quotes_description_not_blank check (length(btrim(description)) > 0),
  constraint quotes_agreed_price_non_negative check (agreed_price is null or agreed_price >= 0),
  constraint quotes_non_standard_requires_approval check (
    is_standard
    or outcome = 'pending'
    or (management_approved_by is not null and management_approved_at is not null)
  ),
  constraint quotes_accepted_has_price check (outcome <> 'accepted' or agreed_price is not null),
  constraint quotes_closed_has_recorder check (
    outcome = 'pending' or closed_by_employee_id is not null
  )
);

comment on table public.quotes is
  'Work quotes. Closed outside the system and recorded here; a non-standard price cannot be recorded as closed without management approval.';

create trigger quotes_set_updated_at
  before update on public.quotes
  for each row execute function public.set_updated_at();

create trigger quotes_terminal_status
  before update on public.quotes
  for each row execute function public.forbid_terminal_status_change(
    '{accepted,declined}', 'outcome'
  );

create index quotes_site_id_idx on public.quotes (site_id) where deleted_at is null;
create index quotes_outcome_idx on public.quotes (outcome) where deleted_at is null;
create unique index quotes_client_change_id_unique on public.quotes (client_change_id)
  where client_change_id is not null;
