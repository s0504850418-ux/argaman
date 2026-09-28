-- ARGAMAN - a site's contact person and its regular technician
-- (owner instruction, round 2a, 2026-09-29, items 4, 7 and 9).
--
-- contact_name / contact_phone: the person at the branch a technician rings
-- on the way (item 7: GET /technicians/:id/day returns them for each visit)
-- and the office edits on the site card (item 4). Free text, optional, not
-- financial - the office edits them under sites (U) like the address.
--
-- default_technician_id: "טכנאי קבוע" (item 9). The rolling visits generated
-- for the site are assigned to this technician automatically
-- (scheduling-service.ts); the office may still change one visit through
-- POST /visits/:id/assign. Null means nobody: generated visits stay
-- unassigned, as before this migration. Only an active technician or senior
-- technician may be named - the API checks it, because a role can change
-- after the fact and a constraint here could not follow it.
--
-- Nothing is backfilled: every existing site reads exactly as before.

alter table public.sites
  add column contact_name text,
  add column contact_phone text,
  add column default_technician_id uuid references public.employees (id) on delete restrict;

alter table public.sites
  add constraint sites_contact_name_not_blank
    check (contact_name is null or length(btrim(contact_name)) > 0),
  add constraint sites_contact_phone_not_blank
    check (contact_phone is null or length(btrim(contact_phone)) > 0);

comment on column public.sites.contact_name is
  'The contact person at the branch (round 2a item 7). Optional, non-financial.';
comment on column public.sites.contact_phone is
  'The contact person''s telephone, as typed (round 2a item 7). Optional, non-financial.';
comment on column public.sites.default_technician_id is
  'The site''s regular technician (round 2a item 9): generated visits are assigned to them. Null = nobody.';

create index sites_default_technician_idx on public.sites (default_technician_id)
  where default_technician_id is not null;
