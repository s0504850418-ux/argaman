-- ARGAMAN — SOS reminders get a ceiling (DECISIONS.md §30).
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
-- Additive only. The mark is a timestamp, not a state: STATE_MACHINES.md §3
-- is unchanged, and a marked call can still be claimed, assigned or closed.
-- The log gets one event type so the call's own journal says when and why the
-- reminders stopped.

alter type public.sos_event_type add value if not exists 'manual_handling_required';

alter table public.sos_requests
  add column if not exists manual_handling_required_at timestamptz;

comment on column public.sos_requests.manual_handling_required_at is
  'Set once, by the reminder sweep, when a call still waiting three hours after its arrival target stops being reminded about (DECISIONS.md §30). Null otherwise.';
