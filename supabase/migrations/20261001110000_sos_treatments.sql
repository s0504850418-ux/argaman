-- ARGAMAN - the treatment stage of an emergency call (fix run 2026-10-01,
-- finding 4). The desired flow: opened -> claimed -> en route -> arrived ->
-- TREATMENT -> departed -> closed. What was done on site is a record of its
-- own, append-only, written by the handler after arrival: what was treated,
-- or why it was not completed. "The call was handled" on the timeline reads
-- from here instead of staying "not yet" after the departure.
--
-- Deliberately OUTSIDE the billing path and the event clock: the recorded
-- events (claim, en route, arrival, departure) and their times are untouched,
-- and the charge still runs from technician_arrived_at to
-- technician_departed_at on sos_requests. Nothing here is computed on.

create table public.sos_treatments (
  id uuid primary key default gen_random_uuid(),
  sos_request_id uuid not null references public.sos_requests (id) on delete restrict,
  -- Denormalised on purpose, like visit_change_request_resolutions: RLS and
  -- the demo flag read it without a join.
  site_id uuid not null references public.sites (id) on delete restrict,
  treated_by_employee_id uuid not null references public.employees (id) on delete restrict,
  -- True: the fault was fixed; the note says what was done. False: it was
  -- not completed; the reason says why.
  completed boolean not null,
  note text,
  incomplete_reason text,
  treated_at timestamptz not null default now(),
  client_change_id uuid,
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  constraint sos_treatments_completed_has_note check (
    completed = false or length(btrim(coalesce(note, ''))) > 0
  ),
  constraint sos_treatments_incomplete_has_reason check (
    completed = true or length(btrim(coalesce(incomplete_reason, ''))) > 0
  )
);

comment on table public.sos_treatments is
  'What the handler did on site, per emergency call: append-only documentation. Display and audit only; the charge still runs from arrival to departure on sos_requests.';

-- A record of what happened is history: corrections are a newer row.
create trigger sos_treatments_append_only
  before update or delete on public.sos_treatments
  for each row execute function public.forbid_update_and_delete();

create trigger sos_treatments_inherit_demo_flag
  before insert on public.sos_treatments
  for each row execute function public.inherit_demo_flag('sos_requests', 'sos_request_id');

create unique index sos_treatments_client_change_idx
  on public.sos_treatments (client_change_id)
  where client_change_id is not null;
create index sos_treatments_request_idx
  on public.sos_treatments (sos_request_id, treated_at desc);
create index sos_treatments_site_idx on public.sos_treatments (site_id);

-- RLS: reads for staff who can read the site; writes only through the API as
-- service_role, like every table. No customer-side policy: the customer's
-- answer is serialised by the API from the call itself.
alter table public.sos_treatments enable row level security;
create policy sos_treatments_select
  on public.sos_treatments for select to authenticated
  using (public.auth_employee_id() is not null
         and public.auth_can_read_site(sos_treatments.site_id));
-- Born after 20260927495000, so the restrictive live-session policy rides
-- in the table's own migration.
create policy live_session_required on public.sos_treatments
  as restrictive for all to authenticated
  using ((select public.auth_session_live_and_assured()));
grant select on public.sos_treatments to authenticated;
