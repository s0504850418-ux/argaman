-- rollback-of: 20261001110000_sos_treatments.sql
-- policy: reversible
-- loses-table: public.sos_treatments
-- (the loss: every treatment record written)
--
-- ARGAMAN - drops the emergency-call treatment record whole. Nothing else
-- references it; sos_requests, its events, its times and its billing stand
-- exactly as before the migration.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

drop table if exists public.sos_treatments;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20261001110000';
  end if;
end
$history$;
