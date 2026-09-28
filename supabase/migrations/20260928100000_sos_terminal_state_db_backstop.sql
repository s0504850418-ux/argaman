-- ARGAMAN - SOS "closed without service" gets the same database backstop
-- every other terminal state already has (found by the frozen-docs audit,
-- 2026-09-27; owner instruction the same day).
--
-- STATE_MACHINES.md line 56 says closed_without_service, like resolved, is
-- terminal ("-> anything (terminal)"). The service layer (SOS_MACHINE)
-- already enforces that correctly. The database trigger did not:
-- sos_requests_terminal_status was created with '{resolved}' only
-- (20260909100500_sos.sql), before closed_without_service existed
-- (20260925100000_sos_closed_without_service_values.sql). A direct SQL
-- write - a fixup script, a future migration, an admin console query -
-- could silently reopen a call that was closed without service, unlike
-- tickets, visits, charges and leads, whose terminal-state triggers were
-- correctly given every terminal value they have.

drop trigger if exists sos_requests_terminal_status on public.sos_requests;
create trigger sos_requests_terminal_status
  before update on public.sos_requests
  for each row execute function public.forbid_terminal_status_change(
    '{resolved,closed_without_service}', 'status'
  );

-- Second, related gap: nothing in the database required
-- sos_requests.status = 'resolved' before a charge of charge_type = 'sos'
-- could be created. enforce_charge_source() already checks the source's
-- status for 'surcharge' (status = 'approved'), and a separate trigger
-- checks it for 'overage' (status = 'management_reviewed') - but the 'sos'
-- branch only ever looked up site_id, no status check at all. "Never
-- billed" for a closed-without-service call held only in application code
-- (billing-service.ts). Same rule the owner asked for on payroll expenses:
-- a rule that must never be violated is enforced in the database, not only
-- in whichever service happens to be running the request.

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
      select site_id into source_site_id from public.sos_requests
       where id = new.source_id and status = 'resolved';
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
  'A charge source must exist, be at the site it names, and (for sos/surcharge) be in the status that makes it billable - never a status check left to the caller. Amended 2026-09-27 to add the sos = resolved check.';
