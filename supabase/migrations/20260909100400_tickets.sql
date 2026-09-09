-- ARGAMAN — tickets, attachments and status history. ERD.md section 5.

create table public.tickets (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites (id) on delete restrict,
  /*
   * Every ticket must end up attached to a visit. It is nullable only for the
   * transient `open` state before assignment, and for a ticket cancelled
   * before it was ever assigned — the CHECK below is what makes that precise
   * rather than a comment.
   */
  visit_id uuid references public.visits (id) on delete restrict,

  title text not null,
  description text,
  priority public.ticket_priority not null default 'normal',
  -- Advisory only. Never blocks work and never gates a status change.
  estimated_minutes integer,

  status public.ticket_status not null default 'open',

  -- Polymorphic creator. Exactly one of the two id columns is set, and
  -- created_by_type must agree with which one.
  created_by_type public.actor_type not null,
  created_by_customer_user_id uuid references public.customer_users (id) on delete restrict,
  created_by_employee_id uuid references public.employees (id) on delete restrict,

  -- Populated when a technician closes the ticket as incomplete. Management
  -- then decides whether to cancel, defer or move it to the next visit.
  incomplete_reason text,

  -- Set when the customer cancelled it themselves, which is a different
  -- business event from an office-side cancellation.
  cancelled_by_customer_user_id uuid references public.customer_users (id) on delete restrict,
  cancelled_at timestamptz,

  -- Idempotency backstop. Paired with the Idempotency-Key header
  -- (API_CONTRACTS.md section 5) and the offline client_change_id
  -- (OFFLINE_SYNC_SPEC.md section 3), so a replayed request cannot create a
  -- second row even if the application-layer check is bypassed.
  client_change_id uuid,

  -- Server-authoritative concurrency counter (OFFLINE_SYNC_SPEC.md section 3).
  version integer not null default 1,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,

  constraint tickets_title_not_blank check (length(btrim(title)) > 0),
  constraint tickets_estimated_minutes_positive check (
    estimated_minutes is null or estimated_minutes > 0
  ),
  constraint tickets_exactly_one_creator check (
    (created_by_customer_user_id is not null)::int + (created_by_employee_id is not null)::int = 1
  ),
  constraint tickets_creator_type_matches check (
    (created_by_type = 'customer_user' and created_by_customer_user_id is not null)
    or (created_by_type = 'employee' and created_by_employee_id is not null)
  ),
  -- A ticket may only lack a visit while it is still open, or if it was
  -- cancelled before ever being assigned.
  constraint tickets_requires_visit_once_assigned check (
    visit_id is not null or status in ('open', 'cancelled')
  ),
  constraint tickets_incomplete_has_reason check (
    status <> 'incomplete' or length(btrim(coalesce(incomplete_reason, ''))) > 0
  ),
  constraint tickets_cancelled_has_timestamp check (
    status <> 'cancelled' or cancelled_at is not null
  ),
  constraint tickets_version_positive check (version >= 1)
);

comment on table public.tickets is
  'Customer requests and internal tasks. Every ticket is tied to a visit once assigned; status moves only along STATE_MACHINES.md section 1.';
comment on column public.tickets.estimated_minutes is
  'Advisory only. Never blocking — an underestimate must not prevent the work being recorded.';
comment on column public.tickets.client_change_id is
  'Database-level idempotency backstop for the API Idempotency-Key and the offline queue.';

create trigger tickets_set_updated_at
  before update on public.tickets
  for each row execute function public.set_updated_at();

create trigger tickets_bump_version
  before update on public.tickets
  for each row execute function public.bump_version();

create trigger tickets_terminal_status
  before update on public.tickets
  for each row execute function public.forbid_terminal_status_change(
    '{done,cancelled}', 'status'
  );

create index tickets_site_id_idx on public.tickets (site_id) where deleted_at is null;
create index tickets_visit_id_idx on public.tickets (visit_id) where deleted_at is null;
create index tickets_status_idx on public.tickets (status) where deleted_at is null;
create index tickets_site_status_created_idx on public.tickets (site_id, status, created_at desc)
  where deleted_at is null;
create index tickets_priority_idx on public.tickets (priority)
  where deleted_at is null and priority in ('high', 'sos');
create index tickets_created_by_customer_user_idx on public.tickets (created_by_customer_user_id)
  where created_by_customer_user_id is not null;

create unique index tickets_client_change_id_unique on public.tickets (client_change_id)
  where client_change_id is not null;

-- ---------------------------------------------------------------------------
-- ticket_attachments
-- ---------------------------------------------------------------------------
create table public.ticket_attachments (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.tickets (id) on delete cascade,

  uploaded_by_customer_user_id uuid references public.customer_users (id) on delete restrict,
  uploaded_by_employee_id uuid references public.employees (id) on delete restrict,

  -- Storage object key. Never a public URL: reads go through a short-lived
  -- signed URL issued after an authorization check (Doc 2 section 13).
  file_path text not null,
  file_type text not null,
  file_size_bytes bigint not null,
  tag public.attachment_tag not null default 'general',

  /*
   * The metadata row is created when the technician takes the photo, which may
   * be offline; the binary follows through the separate photo queue
   * (OFFLINE_SYNC_SPEC.md section 6). Keeping the two apart is what lets the
   * mandatory-photo rule be enforced in the database while a "done" ticket is
   * still waiting for its image to upload.
   */
  upload_status public.attachment_upload_status not null default 'pending',
  uploaded_at timestamptz,
  client_change_id uuid,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,

  constraint ticket_attachments_exactly_one_uploader check (
    (uploaded_by_customer_user_id is not null)::int
    + (uploaded_by_employee_id is not null)::int = 1
  ),
  constraint ticket_attachments_file_path_not_blank check (length(btrim(file_path)) > 0),
  constraint ticket_attachments_size_positive check (file_size_bytes > 0),
  constraint ticket_attachments_uploaded_has_timestamp check (
    upload_status <> 'uploaded' or uploaded_at is not null
  )
);

comment on table public.ticket_attachments is
  'Files attached to a ticket. file_path is a private Storage key; access is always through a signed URL after an authorization check.';
comment on column public.ticket_attachments.upload_status is
  'Separates the metadata record from the binary, so a photo taken offline can satisfy the mandatory-photo rule while its upload is still queued.';

create trigger ticket_attachments_set_updated_at
  before update on public.ticket_attachments
  for each row execute function public.set_updated_at();

create index ticket_attachments_ticket_id_idx on public.ticket_attachments (ticket_id)
  where deleted_at is null;
create index ticket_attachments_pending_upload_idx on public.ticket_attachments (upload_status)
  where upload_status <> 'uploaded' and deleted_at is null;
create unique index ticket_attachments_client_change_id_unique
  on public.ticket_attachments (client_change_id)
  where client_change_id is not null;

/*
 * Mandatory completion photo.
 *
 * Closing a ticket as done requires an "after" attachment. STATE_MACHINES.md
 * section 1 states it as a business rule and the service layer enforces it
 * with a clear error; this trigger is the database backstop, so no write path
 * can produce a completed ticket with no evidence of the work.
 *
 * It checks for the attachment RECORD, not a finished upload: a technician who
 * completes a ticket offline has taken the photo, and the binary follows
 * through the photo queue.
 */
create or replace function public.enforce_ticket_completion_photo()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'done' and old.status is distinct from 'done' then
    if not exists (
      select 1
        from public.ticket_attachments
       where ticket_id = new.id
         and tag = 'after'
         and deleted_at is null
         and upload_status <> 'failed'
    ) then
      raise exception
        'Ticket % cannot be completed without an "after" photo attachment.', new.id
        using errcode = 'restrict_violation';
    end if;
  end if;
  return new;
end;
$$;

comment on function public.enforce_ticket_completion_photo() is
  'Database backstop for the mandatory completion photo. Requires the attachment record, not a finished upload, so offline completion still works.';

create trigger tickets_require_completion_photo
  before update on public.tickets
  for each row execute function public.enforce_ticket_completion_photo();

-- ---------------------------------------------------------------------------
-- ticket_status_history — append-only, backs the state machine and the audit.
-- ---------------------------------------------------------------------------
create table public.ticket_status_history (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.tickets (id) on delete restrict,
  -- Null for the row recording creation.
  from_status public.ticket_status,
  to_status public.ticket_status not null,
  changed_by_type public.actor_type not null,
  changed_by_customer_user_id uuid references public.customer_users (id) on delete restrict,
  changed_by_employee_id uuid references public.employees (id) on delete restrict,
  changed_at timestamptz not null default now(),
  note text,
  created_at timestamptz not null default now(),
  constraint ticket_status_history_exactly_one_actor check (
    (changed_by_customer_user_id is not null)::int
    + (changed_by_employee_id is not null)::int = 1
  ),
  constraint ticket_status_history_actor_type_matches check (
    (changed_by_type = 'customer_user' and changed_by_customer_user_id is not null)
    or (changed_by_type = 'employee' and changed_by_employee_id is not null)
  )
);

comment on table public.ticket_status_history is
  'Append-only record of every ticket status change: who, when, from what, to what. Rewriting it is blocked at the database.';

create trigger ticket_status_history_append_only
  before update or delete on public.ticket_status_history
  for each row execute function public.forbid_update_and_delete();

create index ticket_status_history_ticket_id_idx
  on public.ticket_status_history (ticket_id, changed_at desc);
