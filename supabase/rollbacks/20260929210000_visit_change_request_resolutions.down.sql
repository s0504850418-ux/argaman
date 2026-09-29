-- rollback-of: 20260929210000_visit_change_request_resolutions.sql
-- policy: reversible
--
-- ARGAMAN - the down script of the office's "handled" marks on customers'
-- change requests.
--
-- What it undoes: drops public.visit_change_request_resolutions with its
-- policies, trigger and indexes.
--
-- What it loses: every "handled" mark and its note. The requests themselves
-- (visit_customer_responses) are untouched, so every change request whose
-- resolution is dropped goes back to waiting on the office's and the owner's
-- lists. The audit log keeps each act (visit.change_request_resolved).
--
-- Applying the migration again recreates the table empty.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

drop table if exists public.visit_change_request_resolutions;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260929210000';
  end if;
end
$history$;
