-- ARGAMAN — the one-time import path from the temporary CRM. DECISIONS.md §20.
--
-- The real CRM is the one in this schema. Until Argaman is deployed for staff
-- use the team works leads in a temporary tool, and on cutover day its export
-- comes through this door once: CSV in, leads and activities out, and the
-- temporary tool retired. No live sync, no credential, no second CRM.
--
-- Three things a one-time import needs that the CRM did not:
--
--   * an **external identity** on a lead and on an activity — where the record
--     came from and what it was called there — so a second import of the same
--     export finds what the first one wrote and creates nothing. The pair is
--     unique where present, which is the database half of "no duplicates".
--   * a **record of every run**, dry or real, with the files it read and the
--     verdict it reached, so an import is something that can be audited and a
--     confirmation imports exactly the file that was previewed.
--
-- No permission-matrix row: an import is a lead creation, which the matrix
-- already grants, confined to management by owner instruction
-- (IMPLEMENTATION_PLAN.md interpretation 16).

-- ---------------------------------------------------------------------------
-- External identity
-- ---------------------------------------------------------------------------

alter table public.leads
  add column external_source text,
  add column external_id text;

alter table public.leads
  add constraint leads_external_identity_pair
    check ((external_source is null) = (external_id is null)),
  add constraint leads_external_source_shape
    check (external_source is null or external_source ~ '^[a-z][a-z0-9_-]{1,39}$'),
  add constraint leads_external_id_not_blank
    check (external_id is null or length(btrim(external_id)) > 0);

create unique index leads_external_identity_unique
  on public.leads (external_source, external_id)
  where external_id is not null;

comment on column public.leads.external_source is
  'The system this lead was imported from, e.g. airtable. Null for a lead opened here.';
comment on column public.leads.external_id is
  'The record id in that system. Unique per source: a re-import of the same export finds this row rather than creating a second one.';

alter table public.lead_activities
  add column external_source text,
  add column external_id text;

alter table public.lead_activities
  add constraint lead_activities_external_identity_pair
    check ((external_source is null) = (external_id is null)),
  add constraint lead_activities_external_source_shape
    check (external_source is null or external_source ~ '^[a-z][a-z0-9_-]{1,39}$'),
  add constraint lead_activities_external_id_not_blank
    check (external_id is null or length(btrim(external_id)) > 0);

create unique index lead_activities_external_identity_unique
  on public.lead_activities (external_source, external_id)
  where external_id is not null;

comment on column public.lead_activities.external_id is
  'The record id in the system this entry was imported from. Unique per source, so an activity is imported once.';

-- ---------------------------------------------------------------------------
-- Import runs
-- ---------------------------------------------------------------------------

create table public.lead_import_runs (
  id uuid primary key default gen_random_uuid(),
  run_by_employee_id uuid not null references public.employees (id) on delete restrict,
  external_source text not null,
  leads_file_name text,
  activities_file_name text,
  /*
   * The files themselves.
   *
   * Kept on the run so the confirmation imports the exact file that was
   * previewed, not whatever is uploaded next. They are the input, not the
   * outcome: the API never returns them.
   */
  leads_csv text not null,
  activities_csv text,
  status text not null,
  /* Counts, and the unmapped owner addresses. Never a lead's contents. */
  summary jsonb not null,
  /* One entry per row: what would happen to it, or why nothing may. */
  row_results jsonb not null,
  created_at timestamptz not null default now(),
  imported_at timestamptz,
  constraint lead_import_runs_status_known check (status in ('previewed', 'failed', 'imported')),
  constraint lead_import_runs_imported_at_matches_status
    check ((imported_at is null) = (status <> 'imported')),
  constraint lead_import_runs_source_shape check (external_source ~ '^[a-z][a-z0-9_-]{1,39}$')
);

comment on table public.lead_import_runs is
  'Every run of the temporary-CRM import, dry or real, with the files it read and the verdict it reached. A previewed run is the only thing that can be confirmed.';

create index lead_import_runs_created_idx on public.lead_import_runs (created_at desc);

-- Management reads its own runs; only the API writes them.
alter table public.lead_import_runs enable row level security;
revoke all on public.lead_import_runs from anon, authenticated;
grant select on public.lead_import_runs to authenticated;
grant all on public.lead_import_runs to service_role;

create policy lead_import_runs_select_management on public.lead_import_runs
  for select to authenticated
  using (public.auth_is_employee('owner_admin'));
