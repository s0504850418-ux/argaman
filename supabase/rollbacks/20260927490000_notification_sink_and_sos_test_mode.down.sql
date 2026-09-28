-- rollback-of: 20260927490000_notification_sink_and_sos_test_mode.sql
-- policy: reversible
-- loses-table: public.notification_sink
-- refuses-when: any SOS call or delivery is still marked test_mode
--
-- ARGAMAN - the down script of the notification sink and the SOS test call
-- (2026-09-27, release gates item 25).
--
-- What it undoes: the table public.notification_sink; the test_mode column
-- of sos_requests and of notification_deliveries; the three trigger
-- functions and their triggers; and the recipient's inbox policy goes back to
-- the text of 20260909101100_rls_policies.sql.
--
-- What it loses: every row of the sink - the record of what would have been
-- sent, for the environment switch and for test calls alike. The sink is
-- append-only history; that is the price of this rollback, and why it is
-- declared. Applying the migration again creates the sink empty.
--
-- When it refuses, changing nothing: while any SOS call or any delivery is
-- marked test_mode. Without the column a test call reads as a real emergency,
-- and its deliveries - the inbox policy no longer hiding them, the dispatcher
-- no longer routing them to the sink - would reach real people about an
-- emergency that never was. That is the one thing the switch exists to
-- prevent. So the columns are not a declared loss: while this script runs
-- they hold only false, and they come back false.
--
-- Order on a hosted project (docs/RELEASE.md section 3.8): the code that
-- reads the sink and the switch goes back first. The script removes its own
-- row from supabase_migrations.schema_migrations.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

do $refuse$
declare
  calls bigint;
  deliveries bigint;
begin
  select count(*) into calls from public.sos_requests where test_mode;
  select count(*) into deliveries from public.notification_deliveries where test_mode;
  if calls > 0 or deliveries > 0 then
    raise exception
      'rollback of 20260927490000 refused: % SOS call(s) and % deliveries are marked test_mode; without the column they would read as real and reach real people. Forward-fix.',
      calls, deliveries;
  end if;
end
$refuse$;

drop policy notification_deliveries_select_own on public.notification_deliveries;
create policy notification_deliveries_select_own on public.notification_deliveries
  for select to authenticated
  using (
    notification_deliveries.recipient_employee_id = public.auth_employee_id()
    or notification_deliveries.recipient_customer_user_id = public.auth_customer_user_id()
  );

drop table public.notification_sink;

drop trigger notification_deliveries_test_mode_is_fixed on public.notification_deliveries;
drop function public.notification_deliveries_test_mode_is_fixed();
drop trigger notification_deliveries_mark_test_call on public.notification_deliveries;
drop function public.notification_deliveries_mark_test_call();
drop trigger sos_requests_test_mode_is_fixed on public.sos_requests;
drop function public.sos_requests_test_mode_is_fixed();

alter table public.notification_deliveries drop column test_mode;
alter table public.sos_requests drop column test_mode;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260927490000';
  end if;
end
$history$;
