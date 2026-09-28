-- rollback-of: 20260929100200_visit_customer_responses.sql
-- policy: reversible
--
-- ARGAMAN - the down script of the customers' answers to their visits.
--
-- What it undoes: drops public.visit_customer_responses with its policies,
-- trigger and indexes.
--
-- What it loses: every confirmation and change request a customer sent from
-- the portal, and with them the change requests waiting on the office's and
-- the owner's lists. The audit log keeps each answer
-- (visit.customer_responded). No visit was moved by an answer, so no visit
-- changes.
--
-- Applying the migration again recreates the table empty.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

drop table if exists public.visit_customer_responses;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260929100200';
  end if;
end
$history$;
