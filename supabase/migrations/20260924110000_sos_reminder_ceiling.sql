-- ARGAMAN — SOS reminders get a ceiling, and a call nobody took can be closed (DECISIONS.md §30).
--
-- One call on Staging sent over 200 reminders to eight people for more than
-- twenty hours, including 05:50 and 06:35. The owner's rule of 2026-09-24:
--
--   * reminders go out only inside the SOS service hours, 07:00-21:00
--     Jerusalem; outside them nothing is sent, and the schedule resumes in the
--     morning;
--   * three hours after the arrival target the reminders stop for good. The
--     call is marked as needing manual handling and management gets ONE
--     notification.
--
-- The mark is a timestamp, not a state: STATE_MACHINES.md §3
-- is unchanged, and a marked call can still be claimed, assigned or closed.
-- The log gets one event type so the call's own journal says when and why the
-- reminders stopped.

alter type public.sos_event_type add value if not exists 'manual_handling_required';

alter table public.sos_requests
  add column if not exists manual_handling_required_at timestamptz;

comment on column public.sos_requests.manual_handling_required_at is
  'Set once, by the reminder sweep, when a call still waiting three hours after its arrival target stops being reminded about (DECISIONS.md §30). Null otherwise.';

-- ---------------------------------------------------------------------------
-- Closing a call nobody took (DECISIONS.md §30).
--
-- STATE_MACHINES.md §3 has always allowed `open -> resolved`, but this table
-- demanded a handler on every call that is not open, so a call nobody took
-- could never be closed at all. Management may now close any call with a
-- reason; the person who closed it is recorded, and stands in for a handler
-- on a call that never had one. Nothing else the constraint forbids changes:
-- a claimed, en-route or escalated call still needs its handler.
-- ---------------------------------------------------------------------------

alter table public.sos_requests
  add column if not exists closed_by_employee_id uuid references public.employees (id)
    on delete restrict;

comment on column public.sos_requests.closed_by_employee_id is
  'Who closed the call through POST /sos/:id/close, with a reason in the journal (DECISIONS.md §30). Null for a call resolved by its handler through the status route.';

alter table public.sos_requests drop constraint if exists sos_requests_claimed_has_handler;
alter table public.sos_requests add constraint sos_requests_claimed_has_handler check (
  status = 'open'
  or claimed_by_employee_id is not null
  or escalated_to_employee_id is not null
  or (status = 'resolved' and closed_by_employee_id is not null)
);
