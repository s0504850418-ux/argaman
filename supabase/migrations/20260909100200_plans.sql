-- ARGAMAN — plans, pricing and versioning. ERD.md section 3.
--
-- The rule that shapes this file: a price or terms change NEVER updates a row
-- in place. It closes the current row's validity window and inserts a new one.
-- Everything financial downstream reads a snapshot, so history stays true even
-- after the plan changes (Doc 2 section 6).

-- ---------------------------------------------------------------------------
-- plan_templates — the base plan definitions, editable through the admin UI
-- rather than hard-coded.
-- ---------------------------------------------------------------------------
create table public.plan_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  visits_per_month integer not null,
  hours_per_visit numeric(5, 2) not null,
  monthly_price numeric(12, 2) not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint plan_templates_name_not_blank check (length(btrim(name)) > 0),
  constraint plan_templates_visits_positive check (visits_per_month > 0),
  constraint plan_templates_hours_positive check (hours_per_visit > 0),
  constraint plan_templates_price_non_negative check (monthly_price >= 0)
);

comment on table public.plan_templates is
  'Base plan definitions. Editable by management; a site plan snapshots from one rather than pointing at it.';

create trigger plan_templates_set_updated_at
  before update on public.plan_templates
  for each row execute function public.set_updated_at();

create unique index plan_templates_name_unique on public.plan_templates (lower(btrim(name)))
  where deleted_at is null;

-- ---------------------------------------------------------------------------
-- site_plans — the versioned plan instance applied to a site.
-- ---------------------------------------------------------------------------
create table public.site_plans (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites (id) on delete restrict,
  -- Null means fully custom, not derived from any template.
  based_on_template_id uuid references public.plan_templates (id) on delete restrict,
  plan_type public.plan_type not null default 'standard',

  -- Snapshot fields. They may diverge from the template, and they must: the
  -- template can change later without rewriting what this site agreed to.
  visits_per_month integer not null,
  hours_per_visit numeric(5, 2) not null,
  monthly_price numeric(12, 2) not null,

  -- Meaningful only for a frozen plan. Default 2 per business decision,
  -- overridable per site.
  min_visits_guaranteed integer,

  discount_notes text,
  valid_from date not null,
  -- Null means this is the currently active version.
  valid_to date,
  change_reason text,
  created_by uuid not null references public.employees (id) on delete restrict,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  constraint site_plans_visits_positive check (visits_per_month > 0),
  constraint site_plans_hours_positive check (hours_per_visit > 0),
  constraint site_plans_price_non_negative check (monthly_price >= 0),
  constraint site_plans_valid_range check (valid_to is null or valid_to > valid_from),
  constraint site_plans_min_visits_frozen_only check (
    min_visits_guaranteed is null
    or (plan_type = 'frozen' and min_visits_guaranteed >= 0)
  )
);

comment on table public.site_plans is
  'Versioned plan instances. A change inserts a new row and closes the previous one; rows are never edited to change price or terms.';
comment on column public.site_plans.min_visits_guaranteed is
  'Only meaningful when plan_type = frozen. Business default is 2, overridable per site.';

create trigger site_plans_set_updated_at
  before update on public.site_plans
  for each row execute function public.set_updated_at();

create index site_plans_site_id_idx on public.site_plans (site_id);
create index site_plans_site_valid_from_idx on public.site_plans (site_id, valid_from desc);

-- At most one open-ended version per site: two rows with `valid_to is null`
-- would make "the current plan" ambiguous.
create unique index site_plans_one_current_per_site
  on public.site_plans (site_id)
  where valid_to is null;

/*
 * Versions of one site's plan may not overlap in time.
 *
 * Without this, a mistimed change produces two plans that both claim a given
 * day, and the monthly charge for that day becomes ambiguous. `daterange` with
 * an exclusion constraint expresses the rule directly; the half-open range
 * means a version ending on the day the next begins does not count as overlap.
 */
alter table public.site_plans
  add constraint site_plans_no_overlapping_versions
  exclude using gist (
    site_id with =,
    daterange(valid_from, valid_to, '[)') with &&
  );

-- ---------------------------------------------------------------------------
-- recurring_visit_patterns — the source the six-month visit schedule is
-- generated from.
-- ---------------------------------------------------------------------------
create table public.recurring_visit_patterns (
  id uuid primary key default gen_random_uuid(),
  site_plan_id uuid not null references public.site_plans (id) on delete restrict,
  frequency public.visit_frequency not null,
  -- ISO weekday, 0 = Sunday. Business days are Sunday to Thursday.
  day_of_week smallint not null,
  start_time_local time not null,
  duration_minutes integer not null,
  -- Anchor for biweekly and custom cadences, so generation is deterministic
  -- and regenerating produces the same dates.
  anchor_date date not null,
  interval_days integer,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint recurring_visit_patterns_day_of_week_valid check (day_of_week between 0 and 6),
  constraint recurring_visit_patterns_duration_positive check (duration_minutes > 0),
  constraint recurring_visit_patterns_custom_needs_interval check (
    frequency <> 'custom' or (interval_days is not null and interval_days > 0)
  )
);

comment on table public.recurring_visit_patterns is
  'Source pattern for six-month forward visit generation. Regenerated on plan change, freeze or cancellation — future visits only.';
comment on column public.recurring_visit_patterns.anchor_date is
  'Makes biweekly and custom cadences deterministic, so regeneration reproduces the same dates rather than drifting.';

create trigger recurring_visit_patterns_set_updated_at
  before update on public.recurring_visit_patterns
  for each row execute function public.set_updated_at();

create index recurring_visit_patterns_site_plan_id_idx
  on public.recurring_visit_patterns (site_plan_id)
  where deleted_at is null and active;
