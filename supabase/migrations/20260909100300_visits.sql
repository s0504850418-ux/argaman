-- ARGAMAN — visits, assignments and the waitlist. ERD.md section 4.

create table public.visits (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites (id) on delete restrict,
  site_plan_id uuid not null references public.site_plans (id) on delete restrict,
  -- Generated from a recurring pattern, or null for a one-off visit.
  generated_from_pattern_id uuid references public.recurring_visit_patterns (id) on delete set null,

  scheduled_date date not null,
  scheduled_start_time time not null,
  planned_duration_minutes integer not null,

  status public.visit_status not null default 'scheduled',

  actual_start_at timestamptz,
  actual_end_at timestamptz,

  cancelled_reason text,
  cancelled_at timestamptz,
  -- True when this visit was cancelled seven or more days ahead and the site
  -- joined the waitlist for a replacement slot.
  waitlist_flag boolean not null default false,

  -- OFFLINE_SYNC_SPEC.md section 3. A technician starts and ends work offline,
  -- so a visit is a syncable entity and carries the concurrency counter.
  version integer not null default 1,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,

  constraint visits_duration_positive check (planned_duration_minutes > 0),
  constraint visits_actual_range check (
    actual_end_at is null or actual_start_at is null or actual_end_at >= actual_start_at
  ),
  constraint visits_cancelled_has_reason check (
    status <> 'cancelled' or cancelled_at is not null
  ),
  constraint visits_version_positive check (version >= 1)
);

comment on table public.visits is
  'Scheduled and completed visits. Plan changes regenerate only future scheduled visits; past visits are never rewritten.';
comment on column public.visits.waitlist_flag is
  'Set when a customer cancelled seven or more days ahead, which puts the site on the waitlist for a replacement slot.';

create trigger visits_set_updated_at
  before update on public.visits
  for each row execute function public.set_updated_at();

create trigger visits_bump_version
  before update on public.visits
  for each row execute function public.bump_version();

create trigger visits_terminal_status
  before update on public.visits
  for each row execute function public.forbid_terminal_status_change(
    '{completed,cancelled}', 'status'
  );

create index visits_site_id_scheduled_date_idx on public.visits (site_id, scheduled_date)
  where deleted_at is null;
create index visits_scheduled_date_status_idx on public.visits (scheduled_date, status)
  where deleted_at is null;
create index visits_site_plan_id_idx on public.visits (site_plan_id) where deleted_at is null;
create index visits_status_idx on public.visits (status) where deleted_at is null;

-- ---------------------------------------------------------------------------
-- visit_assignments — many-to-many from day one.
--
-- Doc 2 section 4: even though a single technician per visit is the reality
-- today, the relation is modelled as many-to-many so supporting more than one
-- later is not a schema migration on live data.
-- ---------------------------------------------------------------------------
create table public.visit_assignments (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references public.visits (id) on delete cascade,
  employee_id uuid not null references public.employees (id) on delete restrict,
  role_on_visit public.visit_assignment_role not null default 'primary',
  assigned_by_employee_id uuid references public.employees (id) on delete set null,
  assigned_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint visit_assignments_unique unique (visit_id, employee_id)
);

comment on table public.visit_assignments is
  'Technicians assigned to a visit. Unique per (visit, employee) so nobody is double-assigned.';

create trigger visit_assignments_set_updated_at
  before update on public.visit_assignments
  for each row execute function public.set_updated_at();

create index visit_assignments_employee_id_idx on public.visit_assignments (employee_id)
  where deleted_at is null;
create index visit_assignments_visit_id_idx on public.visit_assignments (visit_id)
  where deleted_at is null;

-- ---------------------------------------------------------------------------
-- waitlist_entries — management-managed; no automatic matching in the MVP.
-- ---------------------------------------------------------------------------
create table public.waitlist_entries (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites (id) on delete restrict,
  original_visit_id uuid not null references public.visits (id) on delete restrict,
  -- Set when management places the site into a replacement slot.
  fulfilled_by_visit_id uuid references public.visits (id) on delete set null,
  requested_at timestamptz not null default now(),
  status public.waitlist_status not null default 'pending',
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint waitlist_entries_fulfilled_has_visit check (
    status <> 'fulfilled' or fulfilled_by_visit_id is not null
  )
);

comment on table public.waitlist_entries is
  'Sites waiting for a replacement slot after cancelling ahead of time. Matched by management; the MVP does not auto-match.';

create trigger waitlist_entries_set_updated_at
  before update on public.waitlist_entries
  for each row execute function public.set_updated_at();

create index waitlist_entries_site_id_idx on public.waitlist_entries (site_id)
  where deleted_at is null;
create index waitlist_entries_status_idx on public.waitlist_entries (status)
  where deleted_at is null;
create unique index waitlist_entries_one_pending_per_visit
  on public.waitlist_entries (original_visit_id)
  where status = 'pending' and deleted_at is null;
