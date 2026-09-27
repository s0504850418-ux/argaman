-- ARGAMAN — one SOS reminder per slot, held by the database as well.
--
-- The reminder sweep (packages/server-core/src/sos-reminders.ts) sends each
-- slot of a waiting call once: minute 5, 10, 15 ... per waiting state. Its
-- dedupe read a log row that, for a slot not yet sent, did not exist, so two
-- sweeps at the same moment both found nothing and both sent. Six concurrent
-- sweeps over six calls wrote 243 reminders where 48 were due
-- (tests/integration/job-idempotency.test.ts, 2026-09-27). The sweep now locks
-- the call's row first; this index is the second layer, the same key the
-- sweep deduplicates on, so a writer that forgets the lock fails instead of
-- sending twice.
--
-- It refuses nothing the sweep would send: the sweep already skips a slot
-- that has a row. Staging held no repeated slot on 2026-09-27 (302 reminder
-- rows, 0 repeats). The table is append-only, so a repeat that did exist
-- could not be removed; the index is then left out with a notice rather than
-- failing the deploy, and the sweep's lock still prevents new repeats.

do $$
begin
  if exists (
    select 1
      from public.sos_escalation_log
     where event_type = 'reminder_sent'
     group by sos_request_id, new_state, detail
    having count(*) > 1
  ) then
    raise notice 'sos_escalation_log already repeats a reminder slot; sos_escalation_log_one_reminder_per_slot not created';
  else
    create unique index if not exists sos_escalation_log_one_reminder_per_slot
      on public.sos_escalation_log (sos_request_id, new_state, detail)
      where event_type = 'reminder_sent';
  end if;
end
$$;
