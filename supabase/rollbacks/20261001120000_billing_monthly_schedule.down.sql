-- rollback-of: 20261001120000_billing_monthly_schedule.sql
-- policy: reversible
--
-- ARGAMAN - unschedules the two monthly billing cron entries. No table, no
-- column and no data is touched: after this the billing run simply has no
-- caller again, exactly as before the migration, and the manual button keeps
-- working. Guarded the same way, for an environment without pg_cron.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

do $$
begin
  if to_regnamespace('cron') is null then
    raise notice 'pg_cron is not installed here; nothing to unschedule';
    return;
  end if;

  begin
    perform cron.unschedule(jobid)
       from cron.job
      where jobname in ('argaman-billing-monthly-winter', 'argaman-billing-monthly-summer');
  exception
    when others then
      raise notice 'the billing schedule could not be removed here (%)', sqlerrm;
  end;
end
$$;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20261001120000';
  end if;
end
$history$;
