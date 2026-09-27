-- rollback-of: 20260927430000_mfa_recovery_codes.sql
-- policy: reversible
-- loses-table: public.mfa_recovery_codes
-- refuses-when: any recovery code is still unspent
--
-- ARGAMAN - the down script of the second factor's recovery codes
-- (2026-09-27, Doc 2 section 19.2).
--
-- What it undoes: the table public.mfa_recovery_codes, with its check
-- constraints, its index, its comments and its row-level security. The
-- second factor itself lives in Supabase's auth.mfa_factors and is not
-- touched.
--
-- What it loses: the table's rows - spent codes only, because of the refusal
-- below. A spent code is never accepted again, so nothing usable is lost.
-- Applying the migration again creates the table empty.
--
-- When it refuses, changing nothing: while any code is unspent. Each unspent
-- code is an enrolled person's only way back in after losing the phone that
-- holds the authenticator; dropping it silently would lock that person out
-- the day the phone is lost. To roll back anyway, the owner first decides
-- that those people will re-issue their codes, and the codes are revoked
-- deliberately - not by this script.
--
-- Order on a hosted project (docs/RELEASE.md section 3.8): the code that
-- reads the table (packages/server-core/src/routes/mfa.ts) goes back first.
-- The script removes its own row from supabase_migrations.schema_migrations.
--
-- Never under supabase/migrations: the CLI must never apply a down script.

do $refuse$
declare
  unspent bigint;
begin
  select count(*) into unspent from public.mfa_recovery_codes where used_at is null;
  if unspent > 0 then
    raise exception
      'rollback of 20260927430000 refused: % recovery code(s) are unspent; dropping them would leave an enrolled person with no way back in after losing the authenticator. Forward-fix, or have the codes re-issued deliberately first.',
      unspent;
  end if;
end
$refuse$;

drop table public.mfa_recovery_codes;

do $history$
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations where version = '20260927430000';
  end if;
end
$history$;
