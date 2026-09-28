-- ARGAMAN - a customer's answer to their next visit (owner instruction,
-- round 2a, 2026-09-29, item 8a: POST /portal/visits/:id/respond).
--
-- Two answers: "confirm" (the visit suits us) and "request_change" (please
-- move it, optionally to a date, with a note). A change request is allowed
-- only while the visit is at least seven days away - the customer's visit
-- window of STATE_MACHINES.md section 2 and PRE_IMPLEMENTATION_CHECKLIST.md
-- line 25 - and the API refuses it closer than that. A request moves nothing
-- by itself: it puts the visit on the office's and the owner's "needs
-- attention" lists, and a person decides.
--
-- Append-only: an answer is a fact about what the customer said and when.
-- A later answer supersedes an earlier one for display; both stay.

create table public.visit_customer_responses (
  id uuid primary key default gen_random_uuid(),
  visit_id uuid not null references public.visits (id) on delete restrict,
  -- Denormalised from the visit so RLS reads one column, as every other
  -- site-scoped table here does. The API writes the visit's own site.
  site_id uuid not null references public.sites (id) on delete restrict,
  customer_user_id uuid not null references public.customer_users (id) on delete restrict,
  action text not null,
  requested_date date,
  note text,
  created_at timestamptz not null default now(),

  constraint visit_customer_responses_action_valid check (
    action in ('confirm', 'request_change')
  ),
  constraint visit_customer_responses_date_only_on_change check (
    action = 'request_change' or requested_date is null
  ),
  constraint visit_customer_responses_note_not_blank check (
    note is null or length(btrim(note)) > 0
  )
);

comment on table public.visit_customer_responses is
  'A customer''s answer to an upcoming visit: confirm, or request a change (round 2a item 8a). Append-only.';

create index visit_customer_responses_visit_idx
  on public.visit_customer_responses (visit_id, created_at desc);
create index visit_customer_responses_site_idx
  on public.visit_customer_responses (site_id, created_at desc);

create trigger visit_customer_responses_append_only
  before update or delete on public.visit_customer_responses
  for each row execute function public.forbid_update_and_delete();

alter table public.visit_customer_responses enable row level security;

-- Whoever may read the visit may read the answers to it: the same helper
-- visits_select uses (staff, a technician on their sites, a customer user on
-- the sites their access list allows).
create policy visit_customer_responses_select on public.visit_customer_responses
  for select to authenticated
  using (public.auth_can_read_site(visit_customer_responses.site_id));

-- 20260927495000 added the restrictive live-session policy to the tables
-- that existed then; a table created afterwards carries it itself, or
-- tests/permissions/rls-live-session.test.ts names it.
create policy live_session_required on public.visit_customer_responses
  as restrictive for all to authenticated
  using ((select public.auth_session_live_and_assured()));

grant select on public.visit_customer_responses to authenticated;
