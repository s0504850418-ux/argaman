-- ARGAMAN — an isolated notification destination, and the SOS test call
-- (2026-09-27, release gates item 25).
--
-- The owner's goal: exercise the whole SOS alert path without any risk of a
-- real notification reaching a customer, a technician or management.
--
-- Two switches share one destination, the sink:
--
--   * the environment switch, NOTIFICATION_DELIVERY_MODE=sink on the `api`
--     function, sends every external channel (push, WhatsApp, SMS, e-mail) of
--     every delivery to the sink. For Staging and QA. The in-app channel keeps
--     working: its row is the inbox itself and it leaves no system;
--   * the call switch, `sos_requests.test_mode`, sends every delivery of one
--     call to the sink — in-app included, so no real person sees a fake
--     emergency in their inbox — even where the environment is live.
--
-- The sink records what would have been sent and never calls a provider. The
-- dispatcher decides the route (packages/server-core/src/notification-service.ts);
-- this file holds the data half and one backstop: a delivery that belongs to a
-- test call is marked as such by the database itself, on insert, whichever
-- code path queued it — the broadcast, an escalation, a manual assignment, a
-- reminder or the hand-over to management.
--
-- Demonstration data (DECISIONS.md section 42) is a different thing: a
-- demonstration call is suppressed (no reminder is ever queued for it); a test
-- call runs the whole path and is routed to the sink.

-- ---------------------------------------------------------------------------
-- The call switch
-- ---------------------------------------------------------------------------

alter table public.sos_requests add column test_mode boolean not null default false;

comment on column public.sos_requests.test_mode is
  'A test call ("קריאת בדיקה"): opened by staff with test_mode, every delivery of the call - in-app, push, WhatsApp and its reminders - goes to notification_sink and never to a person. Set at creation, never changed.';

-- Set at creation and never changed. A call that turned live half way would
-- send its later reminders to real people about an emergency that never was;
-- one that turned into a test would hide a real emergency from them.
create or replace function public.sos_requests_test_mode_is_fixed()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.test_mode is distinct from old.test_mode then
    raise exception 'sos_requests.test_mode is fixed when the call is opened'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger sos_requests_test_mode_is_fixed
  before update of test_mode on public.sos_requests
  for each row execute function public.sos_requests_test_mode_is_fixed();

-- ---------------------------------------------------------------------------
-- Deliveries of a test call
-- ---------------------------------------------------------------------------

alter table public.notification_deliveries add column test_mode boolean not null default false;

comment on column public.notification_deliveries.test_mode is
  'The delivery belongs to a test SOS call. The dispatcher sends it to notification_sink on every channel; the inbox never lists it; RLS never shows it to its recipient.';

-- On insert: a delivery whose business event is about a test call is marked,
-- and its title says so. The label is a second line of defence — were the
-- routing ever wrong, what arrived would say "בדיקה" on its face.
create or replace function public.notification_deliveries_mark_test_call()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not new.test_mode and exists (
    select 1
      from public.business_events e
      join public.sos_requests s on s.id = e.related_entity_id
     where e.id = new.business_event_id
       and e.related_entity_type = 'sos_requests'
       and s.test_mode
  ) then
    new.test_mode := true;
  end if;
  if new.test_mode and left(new.title, 12) <> 'קריאת בדיקה:' then
    new.title := 'קריאת בדיקה: ' || new.title;
  end if;
  return new;
end;
$$;

comment on function public.notification_deliveries_mark_test_call() is
  'Release gates item 25: a delivery about a test SOS call is marked test_mode and labelled, whichever code path queued it.';

create trigger notification_deliveries_mark_test_call
  before insert on public.notification_deliveries
  for each row execute function public.notification_deliveries_mark_test_call();

-- Never un-marked: that would release a test delivery to a real person.
create or replace function public.notification_deliveries_test_mode_is_fixed()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.test_mode is distinct from old.test_mode then
    raise exception 'notification_deliveries.test_mode is fixed when the delivery is queued'
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;

create trigger notification_deliveries_test_mode_is_fixed
  before update of test_mode on public.notification_deliveries
  for each row execute function public.notification_deliveries_test_mode_is_fixed();

-- The inbox at the data layer: a recipient reads their own notifications, and
-- never one about a test call.
drop policy notification_deliveries_select_own on public.notification_deliveries;
create policy notification_deliveries_select_own on public.notification_deliveries
  for select to authenticated
  using (
    not notification_deliveries.test_mode
    and (
      notification_deliveries.recipient_employee_id = public.auth_employee_id()
      or notification_deliveries.recipient_customer_user_id = public.auth_customer_user_id()
    )
  );

-- ---------------------------------------------------------------------------
-- The sink
-- ---------------------------------------------------------------------------

create table public.notification_sink (
  id uuid primary key default gen_random_uuid(),
  notification_delivery_id uuid not null references public.notification_deliveries (id) on delete restrict,
  business_event_id uuid not null references public.business_events (id) on delete restrict,
  -- Copied from the event, so a reader of the sink needs no join to see what
  -- the message was about.
  event_type text not null,
  related_entity_type text not null,
  related_entity_id uuid not null,
  channel public.notification_channel not null,
  recipient_type public.notification_recipient_type not null,
  recipient_employee_id uuid references public.employees (id) on delete restrict,
  recipient_customer_user_id uuid references public.customer_users (id) on delete restrict,
  title text not null,
  body text not null,
  -- 1 on the first attempt, as the adapter was told.
  attempt integer not null,
  -- For push: how many registered devices the message would have gone to.
  -- The tokens themselves are never copied here.
  device_count integer not null default 0,
  -- environment: NOTIFICATION_DELIVERY_MODE=sink; test_call: sos_requests.test_mode.
  reason text not null,
  recorded_at timestamptz not null default now(),

  constraint notification_sink_attempt_positive check (attempt >= 1),
  constraint notification_sink_device_count_non_negative check (device_count >= 0),
  constraint notification_sink_reason_known check (reason in ('environment', 'test_call')),
  constraint notification_sink_exactly_one_recipient check (
    (recipient_employee_id is not null)::int + (recipient_customer_user_id is not null)::int = 1
  ),
  -- A retried attempt after a crash between recording and marking the
  -- delivery is the same attempt, not a second message.
  constraint notification_sink_one_row_per_attempt unique (notification_delivery_id, attempt)
);

comment on table public.notification_sink is
  'Every delivery that was routed away from a provider: what would have been sent, to whom, on which channel, on which attempt. Server-only; the owner reads it through GET /notification-sink.';

create index notification_sink_recorded_idx on public.notification_sink (recorded_at desc, id desc);
create index notification_sink_entity_idx on public.notification_sink (related_entity_type, related_entity_id);

-- A record of what happened: never edited, never deleted.
create trigger notification_sink_append_only
  before update or delete on public.notification_sink
  for each row execute function public.forbid_update_and_delete();

-- Server-side machinery: RLS on, no policy, no grant. Only the service role.
alter table public.notification_sink enable row level security;
revoke all on public.notification_sink from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Privileges (added at integration, 2026-09-27, with part B1's
-- 20260927410000_client_roles_least_privilege.sql)
-- ---------------------------------------------------------------------------

-- Trigger functions are never called by a client; the EXECUTE check is made
-- when a trigger is created, not when it fires. Without this, the default
-- EXECUTE-to-PUBLIC made the SECURITY DEFINER one callable by `anon`.
revoke execute on function public.sos_requests_test_mode_is_fixed() from public, anon, authenticated;
revoke execute on function public.notification_deliveries_mark_test_call() from public, anon, authenticated;
revoke execute on function public.notification_deliveries_test_mode_is_fixed() from public, anon, authenticated;

-- Append-only for the platform's service role too, as audit_log is
-- (20260927410000): the row trigger above refuses UPDATE and DELETE, and
-- TRUNCATE fires no row trigger. The service role keeps INSERT and SELECT.
revoke update, delete, truncate on public.notification_sink from service_role;
