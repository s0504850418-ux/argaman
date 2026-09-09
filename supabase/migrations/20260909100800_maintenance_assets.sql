-- ARGAMAN — preventive maintenance checklists and assets.
-- ERD.md sections 9 and 10.

create table public.maintenance_checklist_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  -- Array of checklist item definitions: [{ "key": "...", "label": "..." }]
  items jsonb not null default '[]'::jsonb,
  is_active boolean not null default true,
  created_by_employee_id uuid references public.employees (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint maintenance_checklist_templates_name_not_blank check (length(btrim(name)) > 0),
  constraint maintenance_checklist_templates_items_is_array check (
    jsonb_typeof(items) = 'array'
  )
);

comment on table public.maintenance_checklist_templates is
  'Preventive maintenance checklists. In MVP scope per the confirmed business decisions.';

create trigger maintenance_checklist_templates_set_updated_at
  before update on public.maintenance_checklist_templates
  for each row execute function public.set_updated_at();

create unique index maintenance_checklist_templates_name_unique
  on public.maintenance_checklist_templates (lower(btrim(name)))
  where deleted_at is null;

create table public.visit_checklist_instances (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references public.visits (id) on delete cascade,
  template_id uuid not null references public.maintenance_checklist_templates (id)
    on delete restrict,
  /*
   * Per-item outcome, filled in by the technician:
   * { "<item key>": { "result": "pass" | "fail" | "not_applicable", "note": "..." } }
   */
  results jsonb not null default '{}'::jsonb,
  completed_at timestamptz,
  completed_by_employee_id uuid references public.employees (id) on delete restrict,

  -- Filled in offline (OFFLINE_SYNC_SPEC.md section 1), so it is a syncable
  -- entity and carries the concurrency counter and the idempotency key.
  version integer not null default 1,
  client_change_id uuid,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,

  constraint visit_checklist_instances_results_is_object check (
    jsonb_typeof(results) = 'object'
  ),
  constraint visit_checklist_instances_completed_has_employee check (
    completed_at is null or completed_by_employee_id is not null
  ),
  constraint visit_checklist_instances_version_positive check (version >= 1),
  constraint visit_checklist_instances_unique_per_visit unique (visit_id, template_id)
);

comment on table public.visit_checklist_instances is
  'A checklist filled in during a visit. Editable offline, so it carries a server-authoritative version for conflict detection.';

create trigger visit_checklist_instances_set_updated_at
  before update on public.visit_checklist_instances
  for each row execute function public.set_updated_at();

create trigger visit_checklist_instances_bump_version
  before update on public.visit_checklist_instances
  for each row execute function public.bump_version();

create index visit_checklist_instances_visit_id_idx on public.visit_checklist_instances (visit_id)
  where deleted_at is null;
create unique index visit_checklist_instances_client_change_id_unique
  on public.visit_checklist_instances (client_change_id)
  where client_change_id is not null;

-- ---------------------------------------------------------------------------
-- assets
--
-- Phase 2 feature. The table is created now, per business decision, so the
-- schema does not have to change on live data later; no screens read or write
-- it in the MVP.
-- ---------------------------------------------------------------------------
create table public.assets (
  id uuid primary key default gen_random_uuid(),
  site_id uuid not null references public.sites (id) on delete restrict,
  name text not null,
  model text,
  manufacturer text,
  serial_number text,
  location_note text,
  warranty_until date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint assets_name_not_blank check (length(btrim(name)) > 0)
);

comment on table public.assets is
  'Equipment at a site. Schema present from the MVP by decision; the feature itself is Phase 2.';

create trigger assets_set_updated_at
  before update on public.assets
  for each row execute function public.set_updated_at();

create index assets_site_id_idx on public.assets (site_id) where deleted_at is null;
