-- rollback-of: 20260929100000_site_contact_and_default_technician.sql
-- policy: reversible
--
-- ARGAMAN - the down script of the site contact and regular-technician columns.
--
-- What it undoes: drops sites.contact_name, sites.contact_phone and
-- sites.default_technician_id with their constraints and index.
--
-- What it loses: the contact person and telephone typed on each site, and
-- which technician each site had as its regular one. The visit assignments
-- that were made from that setting stay: they are ordinary visit_assignments
-- rows and nothing here touches them.
--
-- Applying the migration again restores the columns empty.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

drop index if exists public.sites_default_technician_idx;

alter table public.sites
  drop constraint if exists sites_contact_phone_not_blank,
  drop constraint if exists sites_contact_name_not_blank;

alter table public.sites
  drop column if exists default_technician_id,
  drop column if exists contact_phone,
  drop column if exists contact_name;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260929100000';
  end if;
end
$history$;
