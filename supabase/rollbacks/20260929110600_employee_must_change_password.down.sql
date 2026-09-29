-- rollback-of: 20260929110600_employee_must_change_password.sql
-- policy: reversible
-- loses-column: public.employees.must_change_password
--
-- ARGAMAN - the down script of the must-change-password flag.
--
-- What it undoes: drops employees.must_change_password.
--
-- What it loses: which accounts were still holding a management-issued
-- initial password. An account that loses the flag simply keeps working with
-- the password it has; management can reset it again with a new initial
-- password once the column is back.
--
-- Applying the migration again restores the column with every account false.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

alter table public.employees
  drop column if exists must_change_password;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260929110600';
  end if;
end
$history$;
