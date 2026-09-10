-- ARGAMAN — CRM. ERD.md section 14.
--
-- The checklist confirmed "Leads/CRM included in MVP" and no frozen document
-- ever gave it a table. This is that table, plus the two amendments the rest of
-- the system needs in order to hold a lead honestly:
--
--   * a quote may belong to a lead that has no site yet, and
--   * an emergency at a site nobody has ever visited is created rather than
--     refused, and waits in the office queue for a person to route it.
--
-- One database, one customer store. A lead is the record of a conversation
-- before the relationship exists; the moment it exists, customers/sites/
-- customer_users own it and the lead keeps a pointer to what it became.

create type public.lead_source as enum (
  'website', 'whatsapp', 'phone', 'referral', 'outbound', 'other'
);

create type public.lead_stage as enum (
  'new', 'contacted', 'needs_discovery', 'visit_meeting', 'quote_sent',
  'negotiation', 'won', 'lost'
);

create type public.lead_activity_type as enum (
  'created',
  'details_changed',
  'assignment_changed',
  'stage_changed',
  'follow_up_scheduled',
  'follow_up_changed',
  'follow_up_completed',
  'note_added',
  'quote_linked',
  'won',
  'lost',
  'converted'
);

-- ---------------------------------------------------------------------------
-- leads
-- ---------------------------------------------------------------------------
create table public.leads (
  id uuid primary key default gen_random_uuid(),

  /*
   * The only required field.
   *
   * A lead arriving from a web form or a forwarded WhatsApp message may carry
   * nothing else on the first day. Demanding a telephone number here would
   * mean the office either cannot record the lead at all or invents one, and
   * an invented number is worse than an absent one.
   */
  business_name text not null,
  contact_name text,
  phone text,
  email text,
  address text,
  service_area text,

  source public.lead_source not null default 'other',
  notes text,

  -- A lead may exist unassigned, and nothing here assigns one. Automatic
  -- assignment is explicitly out of scope.
  assigned_employee_id uuid references public.employees (id) on delete restrict,

  stage public.lead_stage not null default 'new',

  -- The single next action somebody owes this lead. Past follow-ups are not
  -- rows: they are entries in lead_activities.
  next_follow_up_at timestamptz,

  lost_reason text,
  won_at timestamptz,
  lost_at timestamptz,

  -- What this lead became. All three together or none of them.
  converted_customer_id uuid references public.customers (id) on delete restrict,
  converted_site_id uuid references public.sites (id) on delete restrict,
  converted_at timestamptz,

  created_by_employee_id uuid not null references public.employees (id) on delete restrict,

  client_change_id uuid,
  version integer not null default 1,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,

  constraint leads_business_name_not_blank check (length(btrim(business_name)) > 0),
  constraint leads_lost_has_reason check (
    stage <> 'lost' or (lost_reason is not null and length(btrim(lost_reason)) > 0)
  ),
  constraint leads_lost_has_timestamp check (stage <> 'lost' or lost_at is not null),
  constraint leads_won_has_timestamp check (stage <> 'won' or won_at is not null),
  constraint leads_conversion_all_or_nothing check (
    (converted_at is null and converted_customer_id is null and converted_site_id is null)
    or (converted_at is not null and converted_customer_id is not null
        and converted_site_id is not null)
  ),
  -- Winning is not converting, and converting without winning is not a thing.
  constraint leads_conversion_requires_won check (converted_at is null or stage = 'won'),
  constraint leads_version_positive check (version >= 1)
);

comment on table public.leads is
  'CRM leads: a prospective customer before the relationship exists. Not tenant-scoped — a lead belongs to Argaman, never to a customer.';
comment on column public.leads.assigned_employee_id is
  'The colleague working this lead. Null is normal: nothing assigns a lead automatically.';
comment on column public.leads.next_follow_up_at is
  'The one next action owed. Cleared when the follow-up is completed; the history lives in lead_activities.';
comment on column public.leads.converted_site_id is
  'The site this lead became. Unique, which is the database half of "retrying conversion cannot create a second site".';

create trigger leads_set_updated_at
  before update on public.leads
  for each row execute function public.set_updated_at();

create trigger leads_bump_version
  before update on public.leads
  for each row execute function public.bump_version();

create trigger leads_terminal_stage
  before update on public.leads
  for each row execute function public.forbid_terminal_status_change('{won,lost}', 'stage');

create index leads_stage_idx on public.leads (stage, created_at desc) where deleted_at is null;
create index leads_assigned_idx on public.leads (assigned_employee_id)
  where deleted_at is null and assigned_employee_id is not null;
create index leads_unassigned_idx on public.leads (created_at desc)
  where deleted_at is null and assigned_employee_id is null
    and stage not in ('won', 'lost');
-- Drives the "today" and "overdue" views, which are the screen the office
-- actually opens in the morning.
create index leads_follow_up_idx on public.leads (next_follow_up_at)
  where deleted_at is null and next_follow_up_at is not null
    and stage not in ('won', 'lost');
create index leads_created_idx on public.leads (created_at desc) where deleted_at is null;
create unique index leads_client_change_id_unique on public.leads (client_change_id)
  where client_change_id is not null;
create unique index leads_converted_site_unique on public.leads (converted_site_id)
  where converted_site_id is not null;

-- ---------------------------------------------------------------------------
-- lead_activities — the timeline, append-only.
--
-- Deliberately not a copy of the lead. previous_value and new_value carry the
-- fields that moved and nothing else, so a lead's notes and contact details are
-- not duplicated into history on every edit.
-- ---------------------------------------------------------------------------
create table public.lead_activities (
  id uuid primary key default gen_random_uuid(),
  lead_id uuid not null references public.leads (id) on delete restrict,
  activity_type public.lead_activity_type not null,
  -- Null for a system-generated entry.
  actor_employee_id uuid references public.employees (id) on delete restrict,
  body text,
  previous_value jsonb,
  new_value jsonb,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint lead_activities_note_has_body check (
    activity_type <> 'note_added' or (body is not null and length(btrim(body)) > 0)
  )
);

comment on table public.lead_activities is
  'Append-only CRM timeline. Records which fields moved, never a copy of the record.';

create trigger lead_activities_append_only
  before update or delete on public.lead_activities
  for each row execute function public.forbid_update_and_delete();

create index lead_activities_lead_idx on public.lead_activities (lead_id, occurred_at desc);
create index lead_activities_type_idx on public.lead_activities (activity_type, occurred_at desc);

-- ---------------------------------------------------------------------------
-- quotes — a quote may now belong to a pre-customer lead. ERD.md section 14.3.
--
-- Not exactly-one: at conversion a lead's quote gains a site_id while keeping
-- its lead_id, which is what makes it billable and traceable at the same time.
-- ---------------------------------------------------------------------------
alter table public.quotes alter column site_id drop not null;

alter table public.quotes
  add column lead_id uuid references public.leads (id) on delete restrict;

alter table public.quotes
  add constraint quotes_has_site_or_lead check (site_id is not null or lead_id is not null);

comment on column public.quotes.lead_id is
  'Set when the quote was raised against a CRM lead. Survives conversion, so the deal stays traceable to the conversation that produced it.';

create index quotes_lead_id_idx on public.quotes (lead_id)
  where lead_id is not null and deleted_at is null;

-- ---------------------------------------------------------------------------
-- sos_requests — a site with no technician history. STATE_MACHINES.md §3.
--
-- The request is created and its three-hour clock starts. What it does not get
-- is a guessed technician: it waits, unassigned, in the office queue.
-- ---------------------------------------------------------------------------
alter table public.sos_requests alter column assigned_employee_id drop not null;

comment on column public.sos_requests.assigned_employee_id is
  'The site regular technician, derived from assignment history. Null when the site has none — the request then waits in the office urgent assignment queue rather than being routed to somebody arbitrary.';

create index sos_requests_unassigned_idx on public.sos_requests (requested_at)
  where assigned_employee_id is null and status <> 'resolved' and deleted_at is null;

-- ---------------------------------------------------------------------------
-- device_tokens — the push registry. ERD.md section 14.5.
--
-- Server-owned in the strongest sense available: RLS on, no policy at all, no
-- grant to authenticated. Not even the token's own owner reads this table
-- directly; the API answers for them after checking who is asking.
-- ---------------------------------------------------------------------------
create type public.device_platform as enum ('ios', 'android', 'web');

create table public.device_tokens (
  id uuid primary key default gen_random_uuid(),

  owner_type public.actor_type not null,
  owner_employee_id uuid references public.employees (id) on delete restrict,
  owner_customer_user_id uuid references public.customer_users (id) on delete restrict,

  platform public.device_platform not null,
  /*
   * One row per installation.
   *
   * Unique, because a provider token identifies a device install rather than a
   * person. Re-registering a token that belonged to somebody else moves it,
   * which is what stops a shared handset delivering one person's notifications
   * to the next.
   */
  token text not null,

  -- Operational metadata only: enough to tell two of somebody's devices apart
  -- in a support call, and nothing more.
  device_name text,
  app_version text,

  last_seen_at timestamptz not null default now(),
  revoked_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint device_tokens_exactly_one_owner check (
    (owner_employee_id is not null)::int + (owner_customer_user_id is not null)::int = 1
  ),
  constraint device_tokens_owner_type_matches check (
    (owner_type = 'employee' and owner_employee_id is not null)
    or (owner_type = 'customer_user' and owner_customer_user_id is not null)
  ),
  constraint device_tokens_token_not_blank check (length(btrim(token)) > 0)
);

comment on table public.device_tokens is
  'Server-owned push registry: which devices an actor may be reached on. No provider credential is stored here or anywhere a client can reach.';
comment on column public.device_tokens.revoked_at is
  'Set on logout and on account disablement. The row is kept rather than deleted, so "this device stopped receiving on this date" stays answerable.';

create trigger device_tokens_set_updated_at
  before update on public.device_tokens
  for each row execute function public.set_updated_at();

create unique index device_tokens_token_unique on public.device_tokens (token);
create index device_tokens_employee_idx on public.device_tokens (owner_employee_id)
  where owner_employee_id is not null and revoked_at is null;
create index device_tokens_customer_user_idx on public.device_tokens (owner_customer_user_id)
  where owner_customer_user_id is not null and revoked_at is null;

-- ---------------------------------------------------------------------------
-- Row-Level Security for the new tables.
--
-- Same shape as the rest of rls_policies.sql: no write policy for anybody, and
-- a read policy only where the matrix allows a direct read.
-- ---------------------------------------------------------------------------
alter table public.leads enable row level security;
alter table public.lead_activities enable row level security;
alter table public.device_tokens enable row level security;

revoke all on public.leads, public.lead_activities, public.device_tokens
  from anon, authenticated;

grant select on public.leads, public.lead_activities to authenticated;
grant all on public.leads, public.lead_activities, public.device_tokens to service_role;

/*
 * CRM is management and the office, exactly as quotes are.
 *
 * The policy names the two roles rather than leaning on site scope, because a
 * lead has no site to be scoped by. A customer user therefore reads nothing
 * here under any circumstance — there is no branch that could let them.
 */
create policy leads_select_staff on public.leads
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'office_staff'));

create policy lead_activities_select_staff on public.lead_activities
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'office_staff'));

-- device_tokens deliberately has no policy: the registry is answered for by
-- the API, which knows who is asking, and never read directly by a client.
