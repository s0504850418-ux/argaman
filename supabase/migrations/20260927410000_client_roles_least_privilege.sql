-- Client roles hold SELECT and nothing else: no TRUNCATE, REFERENCES,
-- TRIGGER or MAINTAIN on any public table, and no EXECUTE for `anon` on any
-- SECURITY DEFINER function (release gates, 2026-09-27, item 4).
--
-- What Staging showed (read-only, 2026-09-27):
--
--   * pg_default_acl for tables postgres creates in schema public reads
--     {anon=Dxtm/postgres, authenticated=Dxtm/postgres}: every new table hands
--     both client roles TRUNCATE (D), REFERENCES (x), TRIGGER (t) and
--     MAINTAIN (m). 20260909101100_rls_policies.sql revoked everything from
--     the tables that existed that day; the eleven relations created later
--     without their own `revoke all` kept the four: maintenance_rate_tiers,
--     maintenance_catalog_items, maintenance_surcharges, sos_trigger_reasons,
--     offline_reconciliation_items, quota_ledger_entries, site_contract_terms,
--     surcharge_applications, technician_hour_cost_overrides and the view
--     expenses_effective (plus media_relay_tmp, which no migration creates).
--     TRUNCATE is the one that matters: it is not subject to row-level
--     security and fires no row trigger, so an append-only table defended by
--     a row trigger is not defended against it. PostgREST never issues it,
--     so nothing was reachable today; a privilege nobody needs is still one
--     privilege too many.
--
--   * Sixteen SECURITY DEFINER functions were executable by `anon` through
--     the default EXECUTE-to-PUBLIC. Fifteen are ours: the eleven auth_*
--     helpers the RLS policies call, expense_category_is_payroll, and three
--     trigger functions (the sixteenth, rls_auto_enable, is the platform's
--     event-trigger function and is left alone). With no
--     identity every helper answers null or false, so nothing leaked; the
--     policies need them for `authenticated` only, and a trigger function is
--     never called by a client at all (the EXECUTE check is made when a
--     trigger is created, not when it fires).
--
-- Every statement here is a REVOKE or a GRANT that already holds, so on a
-- database where a privilege is absent it is a no-op.

-- ---------------------------------------------------------------------------
-- Tables and views
-- ---------------------------------------------------------------------------

-- `anon` has no business in schema public at all: every policy is written
-- TO authenticated, and 20260909101100 already granted anon nothing.
revoke all on all tables in schema public from anon;

-- `authenticated` keeps the SELECT grants the migrations gave it and loses
-- the rest.
revoke truncate, references, trigger on all tables in schema public from authenticated;

-- And tables created from now on start the same way. Applies to tables the
-- migration role creates, which is every table in supabase/migrations/.
alter default privileges in schema public
  revoke truncate, references, trigger on tables from anon, authenticated;

-- MAINTAIN exists from PostgreSQL 17 (Staging is 17.6; config.toml pins 17).
do $$
begin
  if current_setting('server_version_num')::integer >= 170000 then
    execute 'revoke maintain on all tables in schema public from anon, authenticated';
    execute 'alter default privileges in schema public revoke maintain on tables from anon, authenticated';
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- SECURITY DEFINER functions
-- ---------------------------------------------------------------------------

-- The helpers the RLS policies call: `authenticated` keeps its explicit grant
-- (20260909101000_auth_helpers.sql, 20260927200000); PUBLIC, and so `anon`,
-- loses the implicit one. service_role is granted explicitly so a platform
-- path that runs as it (and bypasses RLS anyway) keeps what it had.
do $$
declare
  helper text;
begin
  foreach helper in array array[
    'public.auth_employee_id()',
    'public.auth_employee_role()',
    'public.auth_is_employee(public.employee_role[])',
    'public.auth_tenant_boundary_override()',
    'public.auth_customer_user_id()',
    'public.auth_customer_id()',
    'public.auth_customer_user_role()',
    'public.auth_is_account_owner()',
    'public.auth_technician_site_ids()',
    'public.auth_customer_site_ids()',
    'public.auth_can_read_site(uuid)',
    'public.expense_category_is_payroll(uuid)'
  ] loop
    if to_regprocedure(helper) is not null then
      execute format('revoke execute on function %s from public, anon', helper);
      execute format('grant execute on function %s to authenticated, service_role', helper);
    end if;
  end loop;
end
$$;

-- Trigger functions: nobody calls them, so nobody but their owner holds EXECUTE.
do $$
declare
  trigger_function text;
begin
  foreach trigger_function in array array[
    'public.expenses_attribution_consistent()',
    'public.expenses_payroll_recorded_by_owner()',
    'public.inherit_demo_flag()'
  ] loop
    if to_regprocedure(trigger_function) is not null then
      execute format(
        'revoke execute on function %s from public, anon, authenticated',
        trigger_function
      );
    end if;
  end loop;
end
$$;

-- ---------------------------------------------------------------------------
-- audit_log: append-only for the platform's service role too
-- ---------------------------------------------------------------------------

-- The row trigger audit_log_append_only (20260909100900) refuses UPDATE and
-- DELETE on every connection. TRUNCATE fires no row trigger, and service_role
-- holds it through `grant all on all tables ... to service_role`
-- (20260909101100): a request made with the service key could empty the log in
-- one statement. Nothing in the system updates, deletes or truncates the log,
-- so the service role keeps INSERT and SELECT and loses the rest. The table
-- owner is unaffected; so is a restore, which recreates the table.
revoke update, delete, truncate on public.audit_log from service_role;
