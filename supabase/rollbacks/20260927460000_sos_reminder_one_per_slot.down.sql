-- rollback-of: 20260927460000_sos_reminder_one_per_slot.sql
-- policy: reversible
--
-- ARGAMAN - the down script of the one-reminder-per-slot index
-- (2026-09-27, release gates item 19).
--
-- What it undoes: the partial unique index
-- sos_escalation_log_one_reminder_per_slot. The migration created it only
-- where no reminder slot was already repeated, so it may not exist; the drop
-- says "if exists" for that database.
--
-- What it loses: nothing. An index holds no data. The guarantee it gave goes
-- back to the reminder sweep's own lock on the call row
-- (packages/server-core/src/sos-reminders.ts), which the code keeps whether
-- or not this index stands.
--
-- Applying the migration again recreates the index, under the same guard.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

drop index if exists public.sos_escalation_log_one_reminder_per_slot;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260927460000';
  end if;
end
$history$;
