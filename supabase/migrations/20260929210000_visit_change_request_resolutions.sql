-- ARGAMAN - the office's "handled" mark on a customer's change request
-- (owner instruction, round 2b, 2026-09-29, item 8: a change request gets a
-- "handled" state).
--
-- visit_customer_responses is frozen APPEND-ONLY in the ERD: an answer is a
-- fact about what the customer said, and no resolved_* column may be added to
-- it. So the office's act is its own fact, in its own append-only table: who
-- marked the visit's change request handled, when, and what they noted. A
-- request counts as resolved when a resolution row is newer than the visit's
-- latest request_change answer; a NEWER request_change reopens the question
-- by the same comparison, with nothing updated in place.
--
-- Written through POST /visits/:id/change-request/resolve (owner_admin and
-- office_staff). Customers may read it: the portal shows the customer that
-- the office handled their request.

create table public.visit_change_request_resolutions (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references public.visits (id) on delete restrict,
  -- Denormalised from the visit so RLS reads one column, exactly as
  -- visit_customer_responses does. The API writes the visit's own site.
  site_id uuid not null references public.sites (id) on delete restrict,
  resolved_by_employee_id uuid not null references public.employees (id) on delete restrict,
  resolution_note text,
  created_at timestamptz not null default now(),

  constraint visit_change_request_resolutions_note_not_blank check (
    resolution_note is null or length(btrim(resolution_note)) > 0
  )
);

comment on table public.visit_change_request_resolutions is
  'The office''s "handled" mark on a customer''s visit change request (round 2b item 8). Append-only; the companion of visit_customer_responses, which is frozen append-only and takes no resolved_* columns.';

create index visit_change_request_resolutions_visit_idx
  on public.visit_change_request_resolutions (visit_id, created_at desc);
create index visit_change_request_resolutions_site_idx
  on public.visit_change_request_resolutions (site_id, created_at desc);

create trigger visit_change_request_resolutions_append_only
  before update or delete on public.visit_change_request_resolutions
  for each row execute function public.forbid_update_and_delete();

alter table public.visit_change_request_resolutions enable row level security;

-- Whoever may read the visit may read whether its change request was handled:
-- the same helper visit_customer_responses uses (staff, a technician on their
-- sites, a customer user on the sites their access list allows - the portal
-- shows the customer that the office handled their request).
create policy visit_change_request_resolutions_select on public.visit_change_request_resolutions
  for select to authenticated
  using (public.auth_can_read_site(visit_change_request_resolutions.site_id));

-- 20260927495000 added the restrictive live-session policy to the tables
-- that existed then; a table created afterwards carries it itself.
create policy live_session_required on public.visit_change_request_resolutions
  as restrictive for all to authenticated
  using ((select public.auth_session_live_and_assured()));

grant select on public.visit_change_request_resolutions to authenticated;
