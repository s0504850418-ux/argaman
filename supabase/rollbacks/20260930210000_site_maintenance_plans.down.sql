-- rollback-of: 20260930210000_site_maintenance_plans.sql
-- policy: reversible
-- loses-table: public.visit_maintenance_completions
-- loses-table: public.site_maintenance_plan_rows
--
-- ARGAMAN - drops the preventive-maintenance plan feature whole: every
-- recorded completion mark and every plan row of every site. Nothing
-- else references the two tables: visits, checklist templates and instances
-- stand exactly as before the migration, and no column of any existing
-- table was touched. Applying the migration again recreates the feature
-- empty.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

drop table if exists public.visit_maintenance_completions;
drop table if exists public.site_maintenance_plan_rows;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260930210000';
  end if;
end
$history$;
