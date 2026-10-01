-- The monthly billing run, scheduled (owner approval 2026-10-01, finding 3):
-- the first of the month at 06:00 by the Jerusalem wall clock.
--
-- pg_cron speaks UTC, and Israel is UTC+2 in winter and UTC+3 in summer --
-- but never changes its clocks on a first of a month. So two UTC entries
-- cover the whole year (03:00 and 04:00 on day 1), both call the same job
-- path, and the api function runs the job only when Jerusalem actually reads
-- 06:00: exactly one of the two passes, whichever season it is. The job
-- itself is runBilling behind the same unique indexes as the manual button,
-- so even both firing could not issue a charge twice.
--
-- Everything is guarded exactly like 20260923100000_scheduled_jobs.sql: the
-- integration suite applies every migration to a plain PostgreSQL that has
-- no pg_cron, where this reports what it skipped and changes nothing. The
-- call itself goes through public.argaman_call_job, which reads the URL and
-- the bearer key from Vault, so no secret appears here.

do $$
begin
  if to_regnamespace('cron') is null then
    raise notice 'pg_cron is not installed here; the billing schedule was not installed';
    return;
  end if;

  begin
    perform cron.unschedule(jobid)
       from cron.job
      where jobname in ('argaman-billing-monthly-winter', 'argaman-billing-monthly-summer');

    -- Winter (IST, UTC+2): 04:00 UTC is 06:00 in Jerusalem.
    perform cron.schedule(
      'argaman-billing-monthly-winter',
      '0 4 1 * *',
      $job$ select public.argaman_call_job('/jobs/billing/monthly') $job$
    );

    -- Summer (IDT, UTC+3): 03:00 UTC is 06:00 in Jerusalem.
    perform cron.schedule(
      'argaman-billing-monthly-summer',
      '0 3 1 * *',
      $job$ select public.argaman_call_job('/jobs/billing/monthly') $job$
    );
  exception
    when others then
      raise notice 'the billing schedule could not be installed here (%)', sqlerrm;
  end;
end
$$;
