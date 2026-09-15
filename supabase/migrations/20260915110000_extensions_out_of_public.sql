-- ARGAMAN — extensions live in the `extensions` schema, not in `public`.
--
-- QA low finding 3. The foundation migration creates `btree_gist` (needed by
-- the exclusion constraint that forbids overlapping plan versions) and
-- `pgcrypto` without naming a schema. On a Supabase project `pgcrypto` is
-- already installed in `extensions`, so that statement does nothing, but
-- `btree_gist` is not, and it lands in `public` — the schema PostgREST exposes
-- and the one Supabase's database linter flags an extension in.
--
-- Moved here rather than by editing the foundation migration, which is
-- already part of the migration history every environment replays.
--
-- Safe to run anywhere, and a no-op where there is nothing to do:
--
--   * only an extension that is actually in `public` is moved;
--   * only one the migrating role owns — an extension the platform installed
--     is never touched, and on a Supabase project those are already in
--     `extensions`;
--   * both are relocatable, and moving one changes no object that depends on
--     it: the exclusion constraint refers to the operator class by identity,
--     not by name, and keeps enforcing exactly as before.
--
-- Nothing in the application calls a pgcrypto function by name; the local-only
-- password helper (scripts/local-logins.mjs) qualifies it with the schema.

create schema if not exists extensions;

do $$
declare
  ext record;
begin
  for ext in
    select e.extname
      from pg_extension e
      join pg_namespace n on n.oid = e.extnamespace
     where n.nspname = 'public'
       and e.extname in ('btree_gist', 'pgcrypto')
       and pg_has_role(current_user, e.extowner, 'MEMBER')
  loop
    execute format('alter extension %I set schema extensions', ext.extname);
  end loop;
end
$$;

-- Supabase grants these on its own `extensions` schema already; a database
-- that did not have the schema before this migration gets the same.
grant usage on schema extensions to anon, authenticated, service_role;
