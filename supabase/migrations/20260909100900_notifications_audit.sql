-- ARGAMAN — notifications, internal notes, audit log and idempotency.
-- ERD.md sections 11 and 12.
--
-- Doc 2 section 10: the business event and its delivery are separate concepts.
-- One event can fan out to several channels, each with its own outcome and
-- retry state, and the event stays true even if every delivery fails.

create table public.business_events (
  id uuid primary key default gen_random_uuid(),
  event_type text not null,
  related_entity_type text not null,
  related_entity_id uuid not null,
  site_id uuid references public.sites (id) on delete restrict,
  payload jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint business_events_event_type_not_blank check (length(btrim(event_type)) > 0),
  constraint business_events_payload_is_object check (jsonb_typeof(payload) = 'object')
);

comment on table public.business_events is
  'What happened, independent of how anyone was told. Append-only; delivery attempts live in notification_deliveries.';

create trigger business_events_append_only
  before update or delete on public.business_events
  for each row execute function public.forbid_update_and_delete();

create index business_events_type_occurred_idx on public.business_events (event_type, occurred_at desc);
create index business_events_entity_idx on public.business_events (related_entity_type, related_entity_id);
create index business_events_site_idx on public.business_events (site_id) where site_id is not null;

create table public.notification_deliveries (
  id uuid primary key default gen_random_uuid(),
  business_event_id uuid not null references public.business_events (id) on delete restrict,
  recipient_type public.notification_recipient_type not null,
  recipient_employee_id uuid references public.employees (id) on delete restrict,
  recipient_customer_user_id uuid references public.customer_users (id) on delete restrict,
  channel public.notification_channel not null,
  status public.notification_delivery_status not null default 'pending',

  title text not null,
  body text not null,

  -- Provider-side identifier, used to reconcile a delivery webhook back to the
  -- record that caused it and to deduplicate repeated callbacks.
  provider_message_id text,
  failure_reason text,
  retry_count integer not null default 0,
  next_retry_at timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  -- In-app read tracking.
  read_at timestamptz,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint notification_deliveries_exactly_one_recipient check (
    (recipient_employee_id is not null)::int + (recipient_customer_user_id is not null)::int = 1
  ),
  constraint notification_deliveries_recipient_type_matches check (
    (recipient_type = 'employee' and recipient_employee_id is not null)
    or (recipient_type = 'customer_user' and recipient_customer_user_id is not null)
  ),
  constraint notification_deliveries_retry_count_non_negative check (retry_count >= 0)
);

comment on table public.notification_deliveries is
  'One row per channel per recipient: what was sent, to whom, whether it worked, and what retry state it is in.';

create trigger notification_deliveries_set_updated_at
  before update on public.notification_deliveries
  for each row execute function public.set_updated_at();

create index notification_deliveries_event_idx on public.notification_deliveries (business_event_id);
create index notification_deliveries_employee_unread_idx
  on public.notification_deliveries (recipient_employee_id, created_at desc)
  where channel = 'in_app' and read_at is null;
create index notification_deliveries_customer_unread_idx
  on public.notification_deliveries (recipient_customer_user_id, created_at desc)
  where channel = 'in_app' and read_at is null;
-- Drives the retry worker.
create index notification_deliveries_retry_idx on public.notification_deliveries (next_retry_at)
  where status = 'failed' and next_retry_at is not null;
create unique index notification_deliveries_provider_message_unique
  on public.notification_deliveries (channel, provider_message_id)
  where provider_message_id is not null;

-- ---------------------------------------------------------------------------
-- internal_notes — never visible to any customer role.
-- ---------------------------------------------------------------------------
create table public.internal_notes (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites (id) on delete restrict,
  body text not null,
  created_by_employee_id uuid not null references public.employees (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint internal_notes_body_not_blank check (length(btrim(body)) > 0)
);

comment on table public.internal_notes is
  'Staff-only remarks about a site. Invisible to every customer role — a hard rule, enforced by RLS, not a default.';

create trigger internal_notes_set_updated_at
  before update on public.internal_notes
  for each row execute function public.set_updated_at();

create index internal_notes_site_id_idx on public.internal_notes (site_id, created_at desc)
  where deleted_at is null;

-- ---------------------------------------------------------------------------
-- audit_log — append-only, written by the server only.
-- ---------------------------------------------------------------------------
create table public.audit_log (
  id uuid primary key default gen_random_uuid(),
  actor_type public.actor_type,
  actor_employee_id uuid references public.employees (id) on delete restrict,
  actor_customer_user_id uuid references public.customer_users (id) on delete restrict,
  -- e.g. plan.changed, overage.approved, role.changed
  action text not null,
  entity_type text not null,
  entity_id uuid,
  site_id uuid references public.sites (id) on delete restrict,
  previous_value jsonb,
  new_value jsonb,
  -- Correlation id, ties an audited action back to the request that caused it.
  request_id uuid,
  -- True when the action was performed with the super-admin tenant-boundary
  -- override enabled, so those are trivially searchable.
  tenant_boundary_override_used boolean not null default false,
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint audit_log_action_not_blank check (length(btrim(action)) > 0),
  constraint audit_log_actor_consistent check (
    (actor_type is null and actor_employee_id is null and actor_customer_user_id is null)
    or (actor_type = 'employee' and actor_employee_id is not null
        and actor_customer_user_id is null)
    or (actor_type = 'customer_user' and actor_customer_user_id is not null
        and actor_employee_id is null)
  )
);

comment on table public.audit_log is
  'Append-only record of every covered action: plans, prices, overages, approvals, permission changes, assignments, charges, cancellations, freezes. Nobody can update or delete a row.';
comment on column public.audit_log.actor_type is
  'Null for an action taken by a background job rather than a person.';

create trigger audit_log_append_only
  before update or delete on public.audit_log
  for each row execute function public.forbid_update_and_delete();

create index audit_log_entity_idx on public.audit_log (entity_type, entity_id, occurred_at desc);
create index audit_log_actor_employee_idx on public.audit_log (actor_employee_id, occurred_at desc)
  where actor_employee_id is not null;
create index audit_log_action_idx on public.audit_log (action, occurred_at desc);
create index audit_log_site_idx on public.audit_log (site_id, occurred_at desc)
  where site_id is not null;
create index audit_log_override_idx on public.audit_log (occurred_at desc)
  where tenant_boundary_override_used;

-- ---------------------------------------------------------------------------
-- idempotency_keys
--
-- API_CONTRACTS.md section 5: a state-changing POST that creates a financial or
-- business-critical record carries an Idempotency-Key. The stored response is
-- replayed on retry instead of creating a second record. This is the same
-- mechanism the offline queue relies on, keyed by client_change_id.
-- ---------------------------------------------------------------------------
create table public.idempotency_keys (
  id uuid primary key default gen_random_uuid(),
  key uuid not null,
  -- Scoped per actor so two users cannot collide on a generated key, and so
  -- one actor's key can never replay another's response.
  actor_type public.actor_type not null,
  actor_id uuid not null,
  endpoint text not null,
  /*
   * Hash of the request body. A retry of the same call replays the stored
   * response; the same key with a different body is a client bug and is
   * rejected rather than silently returning the wrong result.
   */
  request_fingerprint text not null,
  response_status integer,
  response_body jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  expires_at timestamptz not null,
  constraint idempotency_keys_unique unique (actor_type, actor_id, endpoint, key),
  constraint idempotency_keys_expiry_after_creation check (expires_at > created_at)
);

comment on table public.idempotency_keys is
  'Replay protection for state-changing requests. Backs both the API Idempotency-Key header and the offline queue client_change_id.';

create index idempotency_keys_expires_at_idx on public.idempotency_keys (expires_at);
