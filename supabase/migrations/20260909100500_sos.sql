-- ARGAMAN — SOS requests and escalation history. ERD.md section 6.
--
-- Doc 2 section 8 is explicit: the escalation journal is NOT a JSON blob on the
-- request. It is its own append-only event table, because every status change
-- has to carry who did it, when, and what it moved between.

create table public.sos_requests (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites (id) on delete restrict,

  -- The site's regular technician: the default routing target.
  assigned_employee_id uuid not null references public.employees (id) on delete restrict,
  -- Whoever actually took it. Differs from assigned_employee_id after an
  -- escalation; the original assignment stays for the audit trail.
  claimed_by_employee_id uuid references public.employees (id) on delete restrict,
  escalated_to_employee_id uuid references public.employees (id) on delete restrict,

  status public.sos_status not null default 'open',
  description text,

  requested_at timestamptz not null default now(),
  -- requested_at + the three-hour business SLA.
  arrival_target_at timestamptz not null,
  claimed_at timestamptz,
  en_route_at timestamptz,
  technician_arrived_at timestamptz,
  escalated_at timestamptz,
  resolved_at timestamptz,

  /*
   * Set when arrival fell from the fourth hour onward. This is a side effect
   * of the SLA, not a state transition: it flags the eventual charge so
   * owner_admin can issue a credit note. The amount is a per-incident
   * judgement, which is why no percentage is stored here.
   */
  compensation_due boolean not null default false,

  created_by_customer_user_id uuid references public.customer_users (id) on delete restrict,
  created_by_employee_id uuid references public.employees (id) on delete restrict,

  client_change_id uuid,
  version integer not null default 1,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,

  constraint sos_requests_exactly_one_creator check (
    (created_by_customer_user_id is not null)::int
    + (created_by_employee_id is not null)::int = 1
  ),
  constraint sos_requests_arrival_target_after_request check (arrival_target_at > requested_at),
  constraint sos_requests_claimed_has_handler check (
    status = 'open' or claimed_by_employee_id is not null or escalated_to_employee_id is not null
  ),
  constraint sos_requests_escalated_has_timestamp check (
    escalated_to_employee_id is null or escalated_at is not null
  ),
  constraint sos_requests_resolved_has_timestamp check (
    status <> 'resolved' or resolved_at is not null
  ),
  constraint sos_requests_version_positive check (version >= 1)
);

comment on table public.sos_requests is
  'Emergency call-outs. Escalation is technician-initiated only and never automatic (STATE_MACHINES.md section 3).';
comment on column public.sos_requests.compensation_due is
  'Flags a late arrival for a goodwill credit. The amount is decided per incident by owner_admin and recorded as a credit note.';

create trigger sos_requests_set_updated_at
  before update on public.sos_requests
  for each row execute function public.set_updated_at();

create trigger sos_requests_bump_version
  before update on public.sos_requests
  for each row execute function public.bump_version();

create trigger sos_requests_terminal_status
  before update on public.sos_requests
  for each row execute function public.forbid_terminal_status_change('{resolved}', 'status');

create index sos_requests_site_id_idx on public.sos_requests (site_id) where deleted_at is null;
create index sos_requests_status_idx on public.sos_requests (status) where deleted_at is null;
-- Drives the reminder job: open requests, oldest deadline first.
create index sos_requests_open_by_target_idx on public.sos_requests (arrival_target_at)
  where status in ('open', 'claimed', 'en_route', 'escalated') and deleted_at is null;
create index sos_requests_assigned_employee_idx on public.sos_requests (assigned_employee_id)
  where deleted_at is null;
create unique index sos_requests_client_change_id_unique on public.sos_requests (client_change_id)
  where client_change_id is not null;

-- ---------------------------------------------------------------------------
-- sos_escalation_log — append-only event history.
-- ---------------------------------------------------------------------------
create table public.sos_escalation_log (
  id uuid primary key default gen_random_uuid(),
  sos_request_id uuid not null references public.sos_requests (id) on delete restrict,
  event_type public.sos_event_type not null,
  -- Null for a system-generated event such as a scheduled reminder.
  actor_employee_id uuid references public.employees (id) on delete restrict,
  previous_state public.sos_status,
  new_state public.sos_status,
  detail text,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

comment on table public.sos_escalation_log is
  'Append-only SOS event history: timestamp, actor, previous state, new state. Doc 2 section 8 forbids keeping this as a JSON field.';

create trigger sos_escalation_log_append_only
  before update or delete on public.sos_escalation_log
  for each row execute function public.forbid_update_and_delete();

create index sos_escalation_log_request_idx
  on public.sos_escalation_log (sos_request_id, occurred_at desc);
create index sos_escalation_log_event_type_idx on public.sos_escalation_log (event_type);
