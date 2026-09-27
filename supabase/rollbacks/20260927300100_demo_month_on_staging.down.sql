-- rollback-of: 20260927300100_demo_month_on_staging.sql
-- policy: reversible
-- loses-rows-where: is_demo
-- refuses-when: a row outside the demonstration data references a demonstration row
--
-- ARGAMAN - the down script of the demonstration month (2026-09-27).
--
-- What it undoes: every row marked is_demo, in all twenty-two flagged tables
-- - the month the migration loaded, and whatever the system made from it
-- afterwards (a visit the nightly roll added to a demonstration site is
-- demonstration data too, DECISIONS.md section 42). Applying the migration
-- again loads the month as it was loaded the first time; rows made from it
-- later do not come back. That is the declared loss.
--
-- What survives, unchanged: every row not marked is_demo.
--
-- Where there is nothing to undo - Production, a test database, any database
-- the migration's own guard skipped - it deletes nothing and only removes the
-- CLI's history row, the exact inverse of a migration that did nothing.
--
-- When it refuses, changing nothing: while any row that is not demonstration
-- data references a demonstration row - an audit_log or business_events entry
-- written while someone worked on a demonstration site, a photograph on a
-- demonstration ticket, a checklist, a customer login. Those tables are
-- append-only history (Doc 2 section 9) or hold real objects, and deleting
-- the demonstration rows would mean rewriting or orphaning them. There the
-- migration is forward-fix only, and the way to set the month aside is the
-- flag itself: the "show demo data" switch. On Staging on 2026-09-27, 20
-- audit_log rows, 20 business_events rows and 1 ticket attachment referenced
-- demonstration rows (read-only query through the Supabase MCP), so there
-- this script refuses.
--
-- The append-only guards of the flagged tables (payments, credit notes,
-- status history, the SOS log, overage approvals, the lead timeline, the
-- charges' no-delete rule, the contract terms' immutability) are lifted for
-- the length of this transaction only, and only on rows marked is_demo: they
-- are the demonstration month's own rows. Foreign keys stay enforced
-- throughout (DISABLE TRIGGER USER leaves the constraint triggers alone).
--
-- Never under supabase/migrations: the CLI must never apply a down script.

do $refuse$
declare
  flagged constant text[] := array[
    'customers', 'sites', 'site_plans', 'site_contract_terms', 'recurring_visit_patterns',
    'visits', 'visit_assignments', 'tickets', 'ticket_status_history', 'sos_requests',
    'sos_escalation_log', 'time_overages', 'overage_approvals', 'quotes', 'charges',
    'payments', 'credit_notes', 'expenses', 'leads', 'lead_activities',
    'surcharge_applications', 'quota_ledger_entries'];
  fk record;
  n bigint;
  total bigint := 0;
  detail text := '';
begin
  -- Every foreign key that points at a flagged table, whoever declared it -
  -- read from the catalog, so a table a later migration adds is covered.
  for fk in
    select c.conrelid::regclass::text as child,
           c.confrelid::regclass::text as parent,
           cardinality(c.conkey) as width,
           (select a.attname from pg_attribute a
             where a.attrelid = c.conrelid and a.attnum = c.conkey[1]) as child_column,
           (select a.attname from pg_attribute a
             where a.attrelid = c.confrelid and a.attnum = c.confkey[1]) as parent_column,
           exists (select 1 from pg_attribute a
                    where a.attrelid = c.conrelid and a.attname = 'is_demo'
                      and not a.attisdropped) as child_is_flagged
      from pg_constraint c
     where c.contype = 'f'
       and c.confrelid in (select format('public.%I', x)::regclass from unnest(flagged) as x)
     order by 1, 4
  loop
    if fk.width <> 1 then
      raise exception 'rollback of 20260927300100: % references % by % columns; this script only reads single-column keys',
        fk.child, fk.parent, fk.width;
    end if;
    execute format(
      'select count(*) from %s ch join %s pa on ch.%I = pa.%I where pa.is_demo%s',
      fk.child, fk.parent, fk.child_column, fk.parent_column,
      case when fk.child_is_flagged then ' and not ch.is_demo' else '' end)
      into n;
    if n > 0 then
      total := total + n;
      detail := detail || format('%s.%s: %s; ', fk.child, fk.child_column, n);
    end if;
  end loop;

  if total > 0 then
    raise exception
      'rollback of 20260927300100 refused: % rows outside the demonstration data reference it (%). Deleting the month would rewrite or orphan them; forward-fix, or set the month aside with the "show demo data" switch.',
      total, rtrim(detail, '; ');
  end if;
end
$refuse$;

alter table public.quota_ledger_entries disable trigger user;
alter table public.surcharge_applications disable trigger user;
alter table public.overage_approvals disable trigger user;
alter table public.time_overages disable trigger user;
alter table public.payments disable trigger user;
alter table public.credit_notes disable trigger user;
alter table public.charges disable trigger user;
alter table public.expenses disable trigger user;
alter table public.sos_escalation_log disable trigger user;
alter table public.ticket_status_history disable trigger user;
alter table public.tickets disable trigger user;
alter table public.sos_requests disable trigger user;
alter table public.visit_assignments disable trigger user;
alter table public.visits disable trigger user;
alter table public.recurring_visit_patterns disable trigger user;
alter table public.site_plans disable trigger user;
alter table public.site_contract_terms disable trigger user;
alter table public.lead_activities disable trigger user;
alter table public.quotes disable trigger user;
alter table public.leads disable trigger user;
alter table public.sites disable trigger user;
alter table public.customers disable trigger user;

-- Children before parents, following the foreign keys.
delete from public.quota_ledger_entries where is_demo;
delete from public.surcharge_applications where is_demo;
delete from public.overage_approvals where is_demo;
delete from public.time_overages where is_demo;
delete from public.payments where is_demo;
delete from public.credit_notes where is_demo;
delete from public.charges where is_demo;
delete from public.expenses where is_demo;
delete from public.sos_escalation_log where is_demo;
delete from public.ticket_status_history where is_demo;
delete from public.tickets where is_demo;
delete from public.sos_requests where is_demo;
delete from public.visit_assignments where is_demo;
delete from public.visits where is_demo;
delete from public.recurring_visit_patterns where is_demo;
delete from public.site_plans where is_demo;
delete from public.site_contract_terms where is_demo;
delete from public.lead_activities where is_demo;
delete from public.quotes where is_demo;
delete from public.leads where is_demo;
delete from public.sites where is_demo;
delete from public.customers where is_demo;

alter table public.quota_ledger_entries enable trigger user;
alter table public.surcharge_applications enable trigger user;
alter table public.overage_approvals enable trigger user;
alter table public.time_overages enable trigger user;
alter table public.payments enable trigger user;
alter table public.credit_notes enable trigger user;
alter table public.charges enable trigger user;
alter table public.expenses enable trigger user;
alter table public.sos_escalation_log enable trigger user;
alter table public.ticket_status_history enable trigger user;
alter table public.tickets enable trigger user;
alter table public.sos_requests enable trigger user;
alter table public.visit_assignments enable trigger user;
alter table public.visits enable trigger user;
alter table public.recurring_visit_patterns enable trigger user;
alter table public.site_plans enable trigger user;
alter table public.site_contract_terms enable trigger user;
alter table public.lead_activities enable trigger user;
alter table public.quotes enable trigger user;
alter table public.leads enable trigger user;
alter table public.sites enable trigger user;
alter table public.customers enable trigger user;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260927300100';
  end if;
end
$history$;
