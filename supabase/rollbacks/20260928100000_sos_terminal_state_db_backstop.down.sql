-- rollback-of: 20260928100000_sos_terminal_state_db_backstop.sql
-- policy: reversible
--
-- ARGAMAN - the down script of the SOS terminal-state database backstop
-- (2026-09-27 frozen-docs audit).
--
-- What it undoes: both changes are a create-or-replace over an object that
-- already existed before the migration, so this restores each one's exact
-- prior definition rather than dropping it.
--
--   * sos_requests_terminal_status goes back to forbidding a status change
--     away from only '{resolved}' (20260909100500_sos.sql) - closed_without_service
--     stops being protected by this trigger again.
--   * enforce_charge_source() goes back to looking up an 'sos' charge's
--     source by site_id alone, with no status check
--     (20260927100200_quota_ledger_surcharges_import_duplicates.sql).
--
-- What it loses: no row and no value - both are behaviour changes on
-- existing objects, not new storage. What it gives up is a guarantee: after
-- it, a direct write (a fixup script, a future migration, an admin console
-- query) can again move a closed_without_service call's status, and a charge
-- of charge_type = 'sos' can again be created against a call that is not yet
-- resolved.
--
-- Applying the migration again restores both to the stricter versions.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

drop trigger if exists sos_requests_terminal_status on public.sos_requests;
create trigger sos_requests_terminal_status
  before update on public.sos_requests
  for each row execute function public.forbid_terminal_status_change('{resolved}', 'status');

create or replace function public.enforce_charge_source()
returns trigger
language plpgsql
as $$
declare
  source_site_id uuid;
begin
  case new.charge_type
    when 'plan_monthly' then
      select site_id into source_site_id from public.site_plans where id = new.source_id;
    when 'sos' then
      select site_id into source_site_id from public.sos_requests where id = new.source_id;
    when 'overage' then
      select site_id into source_site_id from public.time_overages where id = new.source_id;
    when 'quote_work' then
      select site_id into source_site_id from public.quotes where id = new.source_id;
    when 'surcharge' then
      select site_id into source_site_id from public.surcharge_applications
       where id = new.source_id and status = 'approved';
  end case;

  if source_site_id is null then
    raise exception
      'Charge source not found: charge_type=% source_id=%', new.charge_type, new.source_id
      using errcode = 'foreign_key_violation';
  end if;

  if source_site_id <> new.site_id then
    raise exception
      'Charge site % does not match the site of its source (%).', new.site_id, source_site_id
      using errcode = 'raise_exception';
  end if;

  return new;
end;
$$;

comment on function public.enforce_charge_source() is
  'A charge source must exist, be at the site it names, and (for surcharge) be in the status that makes it billable - never a status check left to the caller.';

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260928100000';
  end if;
end
$history$;
