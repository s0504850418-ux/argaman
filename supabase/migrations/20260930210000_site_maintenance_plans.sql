-- ARGAMAN - the preventive-maintenance plan of a site (round 2d part 2,
-- owner decisions 1-10 of 2026-09-30, approved for build the same evening).
--
-- Two tables. The plan rows say what the site agreed to and how often -
-- "refrigerators, four of them, every three months" - one plan per site,
-- born empty, edited from the site card or filled in the setup wizard. The
-- completions say which anchored cycle of which row was marked done, on
-- which visit, by whom. Cycles are anchored to the row's start date: due
-- dates are anchor + k * frequency months, computed in
-- @argaman/business-rules (maintenance-plan.ts) - nothing in the database
-- derives a date. A due date at or before the row's latest completed due
-- counts as done (owner condition 1), so editing a live row's frequency or
-- anchor never resurrects a cycle that was already marked.
--
-- Removal is deactivation: nothing is deleted, history stays readable, and
-- the completions are append-only facts like credit notes.

create table public.site_maintenance_plan_rows (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites (id) on delete restrict,

  -- The Hebrew label the office chose. The closed list in the UI is the
  -- active checklist templates plus every label already used on any site;
  -- "other" types free text that becomes reusable by existing in this row.
  equipment_label text not null,
  -- Set when the label came from a checklist template; null for "other".
  -- The template's items open in the visit through the ordinary checklist
  -- instance; an "other" row is a checkmark and writes no instance at all
  -- (owner condition 2).
  template_id uuid references public.maintenance_checklist_templates (id)
    on delete restrict,

  quantity integer not null,
  frequency_months integer not null,
  anchor_date date not null,

  -- Removal is deactivation: nothing is deleted.
  active boolean not null default true,
  disabled_at timestamptz,
  disabled_by_employee_id uuid references public.employees (id)
    on delete restrict,

  created_by_employee_id uuid not null references public.employees (id)
    on delete restrict,
  client_change_id uuid,
  version integer not null default 1,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint smpr_quantity_positive check (quantity >= 1),
  constraint smpr_frequency_allowed check (frequency_months in (1, 2, 3, 6, 12)),
  constraint smpr_label_not_blank check (length(btrim(equipment_label)) > 0),
  constraint smpr_disabled_consistent check (active or disabled_at is not null)
);

comment on table public.site_maintenance_plan_rows is
  'The preventive-maintenance plan of a site (round 2d): equipment - quantity - every N months - anchored start. Rows are deactivated, never deleted.';

create trigger site_maintenance_plan_rows_set_updated_at
  before update on public.site_maintenance_plan_rows
  for each row execute function public.set_updated_at();
create trigger site_maintenance_plan_rows_bump_version
  before update on public.site_maintenance_plan_rows
  for each row execute function public.bump_version();
create trigger site_maintenance_plan_rows_inherit_demo_flag
  before insert on public.site_maintenance_plan_rows
  for each row execute function public.inherit_demo_flag('sites', 'site_id');

create unique index site_maintenance_plan_rows_client_change_idx
  on public.site_maintenance_plan_rows (client_change_id)
  where client_change_id is not null;
create index site_maintenance_plan_rows_site_active_idx
  on public.site_maintenance_plan_rows (site_id) where active;
create index site_maintenance_plan_rows_site_idx
  on public.site_maintenance_plan_rows (site_id);

create table public.visit_maintenance_completions (
  id uuid primary key default gen_random_uuid(),
  plan_row_id uuid not null references public.site_maintenance_plan_rows (id)
    on delete restrict,
  visit_id uuid not null references public.visits (id) on delete restrict,
  -- Denormalised on purpose, like visit_change_request_resolutions: RLS and
  -- the demo flag read the site without a join.
  site_id uuid not null references public.sites (id) on delete restrict,

  -- The anchored cycle target being satisfied - NOT the completion instant.
  due_date date not null,

  completed_by_employee_id uuid not null references public.employees (id)
    on delete restrict,
  completed_at timestamptz not null default now(),
  -- The checklist instance a template-backed row opened; null for "other".
  checklist_instance_id uuid references public.visit_checklist_instances (id)
    on delete restrict,
  -- Whether any item of the row's checklist failed when it was marked.
  found_defect boolean not null default false,

  client_change_id uuid,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),

  -- One mark per cycle: a second visit the same day cannot duplicate it.
  constraint vmc_once_per_cycle unique (plan_row_id, due_date)
);

comment on table public.visit_maintenance_completions is
  'A preventive-maintenance row marked done on a visit (round 2d): which anchored cycle, by whom, and the checklist instance when the row has a template. Append-only.';

create trigger visit_maintenance_completions_append_only
  before update or delete on public.visit_maintenance_completions
  for each row execute function public.forbid_update_and_delete();
create trigger visit_maintenance_completions_inherit_demo_flag
  before insert on public.visit_maintenance_completions
  for each row execute function public.inherit_demo_flag('sites', 'site_id');

create unique index visit_maintenance_completions_client_change_idx
  on public.visit_maintenance_completions (client_change_id)
  where client_change_id is not null;
create index visit_maintenance_completions_visit_idx
  on public.visit_maintenance_completions (visit_id);
create index visit_maintenance_completions_site_idx
  on public.visit_maintenance_completions (site_id);

-- RLS: reads for staff who can read the site (the technician through the
-- sites of their assignments); writes only through the API as service_role,
-- like every table - no write policies exist. No customer role reads the
-- plan: it is an internal work instruction; what the customer agreed to
-- lives in the contract terms, and no portal screen needs these rows.
alter table public.site_maintenance_plan_rows enable row level security;
create policy site_maintenance_plan_rows_select
  on public.site_maintenance_plan_rows for select to authenticated
  using (public.auth_employee_id() is not null
         and public.auth_can_read_site(site_maintenance_plan_rows.site_id));
-- Born after 20260927495000, so the restrictive live-session policy rides
-- in the table's own migration.
create policy live_session_required on public.site_maintenance_plan_rows
  as restrictive for all to authenticated
  using ((select public.auth_session_live_and_assured()));
grant select on public.site_maintenance_plan_rows to authenticated;

alter table public.visit_maintenance_completions enable row level security;
create policy visit_maintenance_completions_select
  on public.visit_maintenance_completions for select to authenticated
  using (public.auth_employee_id() is not null
         and public.auth_can_read_site(visit_maintenance_completions.site_id));
create policy live_session_required on public.visit_maintenance_completions
  as restrictive for all to authenticated
  using ((select public.auth_session_live_and_assured()));
grant select on public.visit_maintenance_completions to authenticated;
