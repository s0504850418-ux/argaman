-- ARGAMAN - the technician hour cost, entered by hand (owner instruction
-- 2026-09-27, part D.6; DECISIONS.md section 41).
--
-- The hour cost is computed, never stored: field-crew costs in a month
-- divided by the hours actually worked in it (completed visits, SOS calls
-- with an arrival and a departure). This table holds the one thing that is
-- not computed - a figure the owner types in for a month, with a reason.
--
-- The screen shows it beside the computed figure, marked as an input, and
-- never in its place silently. Rows are never updated or deleted: a new
-- figure is a new row, and the latest one for a month is the one in force,
-- so every figure ever entered stays readable with who entered it and when.

create table public.technician_hour_cost_overrides (
  id uuid primary key default gen_random_uuid(),
  -- The first day of the month the figure is for.
  period_month date not null,
  amount numeric(12, 2) not null,
  reason text not null,
  set_by_employee_id uuid not null references public.employees (id) on delete restrict,
  set_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint technician_hour_cost_overrides_first_of_month check (
    period_month = date_trunc('month', period_month)::date
  ),
  constraint technician_hour_cost_overrides_amount_positive check (amount > 0),
  constraint technician_hour_cost_overrides_reason_not_blank check (length(btrim(reason)) > 0)
);

comment on table public.technician_hour_cost_overrides is
  'A technician hour cost typed in by management for one month, with a reason. Append-only; the latest row for a month is in force. Shown beside the computed figure as an input, never in its place.';

create index technician_hour_cost_overrides_month_idx
  on public.technician_hour_cost_overrides (period_month, set_at desc);

create trigger technician_hour_cost_overrides_append_only
  before update or delete on public.technician_hour_cost_overrides
  for each row execute function public.forbid_update_and_delete();

-- Management only, as every financial figure: expenses (VF) and the
-- financial dashboard are owner_admin rows in PERMISSION_MATRIX.md.
alter table public.technician_hour_cost_overrides enable row level security;

create policy technician_hour_cost_overrides_select_owner_admin
  on public.technician_hour_cost_overrides
  for select to authenticated
  using (public.auth_is_employee('owner_admin'));

grant select on public.technician_hour_cost_overrides to authenticated;
