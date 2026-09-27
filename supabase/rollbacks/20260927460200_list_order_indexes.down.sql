-- rollback-of: 20260927460200_list_order_indexes.sql
-- policy: reversible
--
-- ARGAMAN - the down script of the list-order indexes
-- (2026-09-27, release gates item 21).
--
-- What it undoes: six indexes - tickets, audit_log and expenses in their list
-- order, the two in-app inbox indexes, and the full index on
-- sites (customer_id).
--
-- What it loses: nothing. Indexes hold no data. The lists and the owner's
-- summary return the same rows without them, at the speeds measured before
-- the migration (docs/PERFORMANCE.md section 9: the first page of tickets
-- about 370 ms, the business summary about 1.35 s, at the comfortable
-- ceiling).
--
-- Never under supabase/migrations: the CLI must never apply a down script.

drop index if exists public.tickets_created_order_idx;
drop index if exists public.audit_log_occurred_order_idx;
drop index if exists public.expenses_created_order_idx;
drop index if exists public.notification_deliveries_employee_inbox_idx;
drop index if exists public.notification_deliveries_customer_inbox_idx;
drop index if exists public.sites_customer_all_idx;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260927460200';
  end if;
end
$history$;
