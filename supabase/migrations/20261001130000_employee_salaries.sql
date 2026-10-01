-- Employee salaries (owner approval 2026-10-01, finding 19: "מאשר משכורות").
--
-- A place to write what each employee costs a month: a global monthly wage,
-- a company car and its monthly cost, and free benefit lines (phone, meals,
-- travel). Display and record only - no tax, no payslip, no link to the
-- money tables: it creates no expense, never touches the technician hour
-- cost, the charges or any report. The owner reads and writes it alone; no
-- other role reaches it through the API, and RLS refuses them the tables
-- themselves.
--
-- History is append-only, like every money-adjacent record here: a raise is
-- a new record with its own effective date, never an edit, so "what did we
-- pay in March" keeps its answer. Benefit lines belong to their record; a
-- new record carries a fresh set.

create table public.employee_salaries (
  id uuid primary key default gen_random_uuid(),
  employee_id uuid not null references public.employees (id) on delete restrict,
  -- Gross, global, monthly. Never an hourly figure (the owner's words).
  monthly_salary numeric(12,2) not null,
  car_provided boolean not null default false,
  -- The monthly cost of the company car, when there is one.
  car_monthly_cost numeric(12,2),
  note text,
  effective_from date not null,
  created_by_employee_id uuid not null references public.employees (id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint employee_salaries_salary_not_negative check (monthly_salary >= 0),
  constraint employee_salaries_car_cost_not_negative check (car_monthly_cost >= 0),
  -- A car cost without a car is a typo the schema refuses.
  constraint employee_salaries_car_cost_only_with_car check (
    car_provided or car_monthly_cost is null
  )
);

comment on table public.employee_salaries is
  'Global monthly pay per employee, append-only: a change is a new record with its own effective date. Owner-only in API and RLS. Records and displays; never creates an expense or touches billing.';

create index employee_salaries_employee_idx
  on public.employee_salaries (employee_id, effective_from desc, created_at desc);

create trigger employee_salaries_append_only
  before update or delete on public.employee_salaries
  for each row execute function public.forbid_update_and_delete();

create table public.employee_salary_benefits (
  id uuid primary key default gen_random_uuid(),
  salary_id uuid not null references public.employee_salaries (id) on delete restrict,
  description text not null,
  amount numeric(12,2) not null,
  created_at timestamptz not null default now(),
  constraint employee_salary_benefits_description_not_blank check (length(btrim(description)) > 0),
  constraint employee_salary_benefits_amount_not_negative check (amount >= 0)
);

comment on table public.employee_salary_benefits is
  'The benefit lines of one salary record (phone, meals, travel...). Append-only with their record.';

create index employee_salary_benefits_salary_idx
  on public.employee_salary_benefits (salary_id);

create trigger employee_salary_benefits_append_only
  before update or delete on public.employee_salary_benefits
  for each row execute function public.forbid_update_and_delete();

-- The owner alone, like every financial figure (PERMISSION_MATRIX.md: the
-- finance rows are owner_admin's). Same shape as
-- technician_hour_cost_overrides: select for the owner, nothing for anyone
-- else, writes through the API only.
alter table public.employee_salaries enable row level security;
alter table public.employee_salary_benefits enable row level security;

create policy employee_salaries_select_owner_admin
  on public.employee_salaries
  for select to authenticated
  using (public.auth_is_employee('owner_admin'));

create policy employee_salary_benefits_select_owner_admin
  on public.employee_salary_benefits
  for select to authenticated
  using (public.auth_is_employee('owner_admin'));

-- Born after 20260927495000, so the restrictive live-session policy rides
-- in the table's own migration, as every table since does.
create policy live_session_required on public.employee_salaries
  as restrictive for all to authenticated
  using ((select public.auth_session_live_and_assured()));
create policy live_session_required on public.employee_salary_benefits
  as restrictive for all to authenticated
  using ((select public.auth_session_live_and_assured()));

grant select on public.employee_salaries to authenticated;
grant select on public.employee_salary_benefits to authenticated;
