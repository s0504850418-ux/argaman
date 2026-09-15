-- ARGAMAN — the office queue for a technician's work that could not be sent.
--
-- OFFLINE_SYNC_SPEC.md section 7: when a technician logs out or is disabled
-- while changes are still queued on the phone, the queue is synced with the
-- previous session if it is still valid; if it is not, the unsynced items are
-- surfaced to an admin/office-staff queue for manual reconciliation rather
-- than silently discarded (QA finding M5).
--
-- The phone keeps each person's unsent work sealed in their own encrypted
-- database. When somebody else then signs in on that phone with a valid
-- session, the app hands the sealed items to this table and removes them from
-- the device. The person submitting never sees their contents; the office
-- reads them here, applies what still applies through the normal screens, and
-- records what it did.
--
-- Nothing here is applied automatically. A status change made against a
-- ticket two days ago may no longer be legal, and the spec's own rule for
-- conflicts (section 5) is that the server state is not overwritten by a
-- stale device.

create type public.offline_reconciliation_status as enum (
  'pending',
  'applied_manually',
  'dismissed'
);

create table public.offline_reconciliation_items (
  id uuid primary key default gen_random_uuid(),

  -- Whose work it was: the auth user the sealed database belonged to, and the
  -- employee record when one still resolves.
  original_auth_user_id uuid not null,
  original_employee_id uuid references public.employees (id) on delete restrict,
  -- Who was signed in on the phone when it was handed over.
  submitted_by_employee_id uuid not null references public.employees (id) on delete restrict,

  -- The device's own identifiers: the change id is the queue key and the
  -- idempotency key, so a hand-over retried after a timeout creates nothing.
  client_change_id uuid not null,
  item_kind text not null,
  entity text not null,
  -- Not a uuid: a checklist entry is identified by visit and template joined.
  entity_id text not null,
  payload jsonb not null,
  client_timestamp timestamptz,
  last_error text,

  status public.offline_reconciliation_status not null default 'pending',
  resolution_note text,
  resolved_by_employee_id uuid references public.employees (id) on delete restrict,
  resolved_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint offline_reconciliation_items_once
    unique (original_auth_user_id, client_change_id),
  constraint offline_reconciliation_items_kind
    check (item_kind in ('change', 'photo')),
  constraint offline_reconciliation_items_entity_not_blank
    check (length(btrim(entity)) > 0 and length(btrim(entity_id)) > 0),
  constraint offline_reconciliation_items_payload_is_object
    check (jsonb_typeof(payload) = 'object'),
  constraint offline_reconciliation_items_resolution_consistent check (
    (status = 'pending'
      and resolved_at is null and resolved_by_employee_id is null and resolution_note is null)
    or (status <> 'pending'
      and resolved_at is not null and resolved_by_employee_id is not null
      and length(btrim(coalesce(resolution_note, ''))) > 0)
  )
);

comment on table public.offline_reconciliation_items is
  'Unsynced offline work from a phone whose owner could no longer send it (OFFLINE_SYNC_SPEC.md section 7). Surfaced to the office for manual reconciliation, never applied automatically.';

create index offline_reconciliation_items_pending_idx
  on public.offline_reconciliation_items (created_at)
  where status = 'pending';

create trigger offline_reconciliation_items_set_updated_at
  before update on public.offline_reconciliation_items
  for each row execute function public.set_updated_at();

-- Read by the office and management only, like every other operational queue
-- the office works. The technician who handed it over, and the one whose work
-- it was, do not read it back: the first never saw it, and the second may be
-- the reason it is here. Writes go through the API, as everywhere.
alter table public.offline_reconciliation_items enable row level security;

grant select on public.offline_reconciliation_items to authenticated;
grant all on public.offline_reconciliation_items to service_role;

create policy offline_reconciliation_items_select_office
  on public.offline_reconciliation_items
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'office_staff'));
