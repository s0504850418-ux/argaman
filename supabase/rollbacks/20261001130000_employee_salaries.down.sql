-- rollback-of: 20261001130000_employee_salaries.sql
-- policy: reversible
-- loses-table: public.employee_salary_benefits
-- loses-table: public.employee_salaries
-- (the loss: every salary record and benefit line typed)
--
-- ARGAMAN - drops the salary tables whole, benefits first for the foreign
-- key. Nothing else references them: no expense, no charge, no report reads
-- them, which is the design (finding 19 - display and record only).
--
-- Never under supabase/migrations: the CLI must never apply a down script.

drop table if exists public.employee_salary_benefits;
drop table if exists public.employee_salaries;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20261001130000';
  end if;
end
$history$;
