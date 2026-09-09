-- ARGAMAN — schema foundation.
--
-- Extensions, every enumerated domain type from ERD.md, and the trigger
-- functions the rest of the schema is built on.
--
-- Conventions applied throughout the migration set, from ERD.md:
--   * primary keys are `uuid default gen_random_uuid()`
--   * `created_at` / `updated_at` are `timestamptz not null default now()`
--     and therefore stored UTC; Asia/Jerusalem is a display concern only
--   * money is `numeric(12,2)`, never float, and never negative
--   * business-history-relevant tables soft-delete via `deleted_at`
--   * append-only tables reject UPDATE and DELETE at the database, not just
--     by convention

create extension if not exists pgcrypto;
create extension if not exists btree_gist;

-- ---------------------------------------------------------------------------
-- Enumerated types (ERD.md)
-- ---------------------------------------------------------------------------

create type public.customer_status as enum ('active', 'frozen', 'cancelled');
create type public.site_status as enum ('active', 'frozen', 'cancelled');

create type public.customer_user_role as enum ('primary_account_owner', 'site_employee');
create type public.customer_user_status as enum ('active', 'disabled');

create type public.employee_role as enum (
  'owner_admin',
  'senior_technician',
  'office_staff',
  'technician'
);
create type public.employee_status as enum ('active', 'disabled');

create type public.plan_type as enum ('standard', 'frozen');
create type public.visit_frequency as enum ('weekly', 'biweekly', 'custom');

-- STATE_MACHINES.md section 2
create type public.visit_status as enum ('scheduled', 'in_progress', 'completed', 'cancelled');
create type public.visit_assignment_role as enum ('primary', 'assisting');
create type public.waitlist_status as enum ('pending', 'fulfilled', 'expired');

-- STATE_MACHINES.md section 1
create type public.ticket_status as enum (
  'open',
  'assigned_to_visit',
  'in_progress',
  'done',
  'incomplete',
  'cancelled'
);
create type public.ticket_priority as enum ('low', 'normal', 'high', 'sos');

create type public.actor_type as enum ('customer_user', 'employee');
create type public.attachment_tag as enum ('before', 'after', 'general');
create type public.attachment_upload_status as enum ('pending', 'uploaded', 'failed');

-- STATE_MACHINES.md section 3
create type public.sos_status as enum ('open', 'claimed', 'en_route', 'escalated', 'resolved');
create type public.sos_event_type as enum (
  'created',
  'reminder_sent',
  'escalated_by_technician',
  'claimed',
  'resolved'
);

-- STATE_MACHINES.md section 4
create type public.overage_status as enum (
  'pending_customer_approval',
  'pending_manual_approval',
  'approved',
  'rejected',
  'management_reviewed'
);
create type public.approval_channel as enum ('customer_digital', 'manual_by_staff');
create type public.approval_decision as enum ('approved', 'rejected');

create type public.quote_source as enum ('technician_identified', 'customer_requested');
-- STATE_MACHINES.md section 5
create type public.quote_outcome as enum ('pending', 'accepted', 'declined');

create type public.charge_type as enum ('plan_monthly', 'sos', 'overage', 'quote_work');
-- STATE_MACHINES.md section 6 — binary. There is deliberately no
-- `partially_paid`: partial payments are not supported in the MVP.
create type public.charge_status as enum ('unpaid', 'paid');

create type public.expense_source as enum ('manual', 'excel_import');
create type public.import_batch_status as enum (
  'uploaded',
  'validated',
  'previewed',
  'confirmed',
  'imported',
  'failed'
);

create type public.notification_recipient_type as enum ('employee', 'customer_user');
create type public.notification_channel as enum ('in_app', 'push', 'whatsapp', 'sms', 'email');
create type public.notification_delivery_status as enum ('pending', 'sent', 'failed', 'delivered');

create type public.checklist_item_result as enum ('pass', 'fail', 'not_applicable');

-- ---------------------------------------------------------------------------
-- Trigger functions
-- ---------------------------------------------------------------------------

comment on schema public is 'ARGAMAN application schema.';

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

comment on function public.set_updated_at() is
  'Keeps updated_at honest. A caller cannot forge it, because the trigger overwrites whatever was supplied.';

/**
 * Server-authoritative optimistic-concurrency counter.
 *
 * OFFLINE_SYNC_SPEC.md section 3 requires `version` to be incremented by the
 * server on every successful update, and section 5 requires conflict detection
 * to be version-based rather than timestamp-based, because device clocks are
 * not trustworthy. Doing the increment in a trigger rather than in each
 * service means no write path can forget it.
 *
 * The optimistic check itself lives in the service layer, which updates with
 * `where id = $1 and version = $2` and treats zero affected rows as a
 * conflict.
 */
create or replace function public.bump_version()
returns trigger
language plpgsql
as $$
begin
  if new.version is distinct from old.version then
    -- A client attempted to set `version` directly. It is server-owned.
    new.version := old.version + 1;
  else
    new.version := old.version + 1;
  end if;
  return new;
end;
$$;

comment on function public.bump_version() is
  'Increments the server-authoritative version column on every update, so offline conflict detection cannot be bypassed.';

/**
 * Blocks UPDATE and DELETE outright.
 *
 * Doc 2 section 9 requires the audit log to be append-only, and ERD.md applies
 * the same rule to the status/escalation history tables and to the approval
 * record. Revoking the grants alone is not enough: a table owner or a
 * `security definer` function would still get through. This makes the
 * guarantee a property of the table.
 */
create or replace function public.forbid_update_and_delete()
returns trigger
language plpgsql
as $$
begin
  raise exception
    'Table %.% is append-only; % is not permitted. Record a new row instead of rewriting history.',
    tg_table_schema, tg_table_name, tg_op
    using errcode = 'restrict_violation';
end;
$$;

comment on function public.forbid_update_and_delete() is
  'Append-only guard for audit and history tables (Doc 2 section 9).';

/**
 * Blocks DELETE only, for tables that may be corrected in place but must never
 * lose a row: the financial ledger. A wrong charge is offset by another
 * record, never erased (STATE_MACHINES.md section 6).
 */
create or replace function public.forbid_delete()
returns trigger
language plpgsql
as $$
begin
  raise exception
    'Table %.% never deletes; issue an offsetting record instead.',
    tg_table_schema, tg_table_name
    using errcode = 'restrict_violation';
end;
$$;

comment on function public.forbid_delete() is
  'Financial ledger guard: rows may be corrected by an offsetting record, never removed.';

/**
 * Rejects any move out of a terminal state.
 *
 * The full transition tables live in packages/business-rules and are enforced
 * by the service layer, which is where STATE_MACHINES.md says they belong.
 * This trigger is the narrow database backstop for the one rule whose breach
 * is unrecoverable — resurrecting a completed, cancelled, resolved or paid
 * record — so it holds even for a write that somehow bypasses the service.
 */
create or replace function public.forbid_terminal_status_change()
returns trigger
language plpgsql
as $$
declare
  terminal_states text[] := tg_argv[0]::text[];
  old_status text := to_jsonb(old) ->> tg_argv[1];
  new_status text := to_jsonb(new) ->> tg_argv[1];
begin
  if old_status = any (terminal_states) and new_status is distinct from old_status then
    raise exception
      'Cannot move %.% out of terminal status "%": % is a terminal state.',
      tg_table_schema, tg_table_name, old_status, old_status
      using errcode = 'restrict_violation';
  end if;
  return new;
end;
$$;

comment on function public.forbid_terminal_status_change() is
  'Database backstop for terminal states in STATE_MACHINES.md. Full transition rules are enforced in the service layer.';
