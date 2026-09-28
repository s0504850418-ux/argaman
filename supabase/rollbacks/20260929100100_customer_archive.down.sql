-- rollback-of: 20260929100100_customer_archive.sql
-- policy: reversible
--
-- ARGAMAN - the down script of the customer archive columns.
--
-- What it undoes: drops customers.archived_at, archived_reason and
-- archived_by_employee_id and their check.
--
-- What it loses: who archived a customer, when and why, as columns. The
-- audit log keeps every archive and restore (customer.archived /
-- customer.restored), and the statuses the archive set (customer and sites
-- `cancelled`, future visits cancelled) are not touched: an archived
-- customer stays cancelled after this script, as a cancelled customer with
-- no recorded reason.
--
-- Applying the migration again restores the columns empty.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

alter table public.customers
  drop constraint if exists customers_archive_recorded_whole;

alter table public.customers
  drop column if exists archived_by_employee_id,
  drop column if exists archived_reason,
  drop column if exists archived_at;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260929100100';
  end if;
end
$history$;
