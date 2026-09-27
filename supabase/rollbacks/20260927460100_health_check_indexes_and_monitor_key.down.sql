-- rollback-of: 20260927460100_health_check_indexes_and_monitor_key.sql
-- policy: reversible
--
-- ARGAMAN - the down script of the health check's indexes and the monitor key
-- (2026-09-27, release gates item 18).
--
-- What it undoes: the two partial indexes on notification_deliveries,
-- notification_deliveries_pending_idx and
-- notification_deliveries_failed_recent_idx.
--
-- What it loses: nothing. Indexes hold no data; the delivery worker and the
-- deep health check read the same rows without them, only by scanning.
--
-- What it leaves: the Vault secret argaman_monitor_key. Vault belongs to an
-- extension, and on Supabase the postgres role does not own what an extension
-- owns (docs/RELEASE.md section 3.8); a rollback that depended on deleting
-- from it could fail halfway. Left in place it unlocks GET /health/deep and
-- nothing else, and only while code that reads it is deployed; applying the
-- migration again finds it and creates nothing ("if not exists"). To retire
-- the key, delete it from the SQL editor: the uptime monitor that holds it
-- then gets 403.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

drop index if exists public.notification_deliveries_pending_idx;
drop index if exists public.notification_deliveries_failed_recent_idx;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260927460100';
  end if;
end
$history$;
