-- ARGAMAN — btree_gist recreated in the `extensions` schema, on every platform.
--
-- QA low finding 3, second attempt. The previous migration
-- (20260915110000_extensions_out_of_public) moved an extension with
-- `alter extension … set schema`, and only when the migrating role owned it.
-- On a Supabase project it never does: `create extension` there is carried out
-- for the `postgres` role by the platform (supautils) as its own superuser, so
-- the extension belongs to `supabase_admin`, the ownership test is false, and
-- that migration did nothing. CI on the real Supabase image proved it: after
-- every migration `btree_gist` was still in `public`.
--
-- What a non-superuser can do on Supabase is create and drop a privileged
-- extension — that is exactly what the platform lets `postgres` do, and it is
-- what Supabase's own guidance for this lint uses. So the extension is dropped
-- and created again where it belongs. The sequence is the same on every server
-- and runs unconditionally, so the path Staging and Production take is the one
-- the integration suite runs on its own PostgreSQL as well.
--
-- `btree_gist` has exactly one dependent: the exclusion constraint that forbids
-- overlapping plan versions (20260909100200_plans.sql). It is dropped first and
-- put back, definition unchanged, once the extension is in place. `drop
-- extension` is deliberately without CASCADE: anything else depending on the
-- extension stops this migration with an error rather than being dropped in
-- silence. Rows are untouched; re-adding the constraint re-validates them.
--
-- `pgcrypto` is not touched here. A Supabase project ships it pre-installed in
-- `extensions`, owned by the platform: the foundation migration's `create
-- extension if not exists` never creates it there, and dropping a
-- platform-installed extension is not this schema's to do. On a plain
-- PostgreSQL the role that ran the foundation migration owns it, and the
-- previous migration already moved it. Nothing in the schema calls a pgcrypto
-- function by name; scripts/local-logins.mjs looks the schema up at run time.

create schema if not exists extensions;
grant usage on schema extensions to anon, authenticated, service_role;

alter table public.site_plans
  drop constraint if exists site_plans_no_overlapping_versions;

drop extension if exists btree_gist;
create extension btree_gist with schema extensions;

alter table public.site_plans
  add constraint site_plans_no_overlapping_versions
  exclude using gist (
    site_id with =,
    daterange(valid_from, valid_to, '[)') with &&
  );
