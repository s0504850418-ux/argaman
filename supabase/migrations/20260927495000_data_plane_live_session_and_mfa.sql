-- The data plane asks what the API asks: is this token's session still alive,
-- and has a second-factor account passed its second factor?
-- (release gates, 2026-09-27; found by part B2, confirmed at integration)
--
-- The apps read nothing through PostgREST: every screen goes through the API
-- (no .from / .rpc / realtime anywhere in apps/ or packages/). The API refuses
-- a token whose session has ended (packages/server-core/src/session.ts) and a
-- management session at aal1 whose account holds a verified factor
-- (packages/server-core/src/mfa.ts). PostgREST verifies the signature only, and
-- `authenticated` keeps SELECT under RLS as the second, independent layer
-- (PRE_IMPLEMENTATION_CHECKLIST.md section 8, "dual-layered"). So, until this
-- migration:
--
--   * a signed-out or revoked device kept reading through PostgREST for the
--     rest of its token's life (jwt_expiry 1800 s);
--   * somebody holding only the owner's password - a token at aal1, no TOTP -
--     read every customer's data through PostgREST, because owner_admin's
--     policies read the whole tenant.
--
-- The fix changes nobody's reach. It adds one condition, checked once per
-- statement, in front of every permissive policy `authenticated` has: the
-- request is refused rows unless its session is live and, where the account
-- holds a verified second factor, the token is at aal2. Who may see what is
-- still decided by the policies that were there.
--
-- Nothing here writes data; it runs anywhere as a no-op on rows.

-- ---------------------------------------------------------------------------
-- The question, asked once
-- ---------------------------------------------------------------------------

create or replace function public.auth_session_live_and_assured()
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  claims jsonb := auth.jwt();
  claimed_user text := claims ->> 'sub';
  claimed_session text := claims ->> 'session_id';
  uuid_shape constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_user uuid;
  v_session uuid;
begin
  -- No identity, or a session claim that cannot name a session: nothing.
  if claims is null or claimed_user is null or claimed_session is null then
    return false;
  end if;
  if claimed_user !~* uuid_shape or claimed_session !~* uuid_shape then
    return false;
  end if;
  v_user := claimed_user::uuid;
  v_session := claimed_session::uuid;

  -- The session the token was issued for, still there and not past its end.
  -- Signing out, "every device", a password change and the API's revocation
  -- all delete the row.
  if not exists (
    select 1 from auth.sessions s
     where s.id = v_session
       and s.user_id = v_user
       and (s.not_after is null or s.not_after > now())
  ) then
    return false;
  end if;

  -- An account that holds a verified second factor reads only at aal2.
  if coalesce(claims ->> 'aal', 'aal1') = 'aal2' then
    return true;
  end if;
  return not exists (
    select 1 from auth.mfa_factors f
     where f.user_id = v_user
       and f.status::text = 'verified'
  );
end;
$$;

comment on function public.auth_session_live_and_assured() is
  'True when the JWT''s session_id names a live auth.sessions row of its own user and, if that user holds a verified second factor, the token is at aal2. The restrictive policy live_session_required puts it in front of every read policy of authenticated (20260927495000).';

revoke execute on function public.auth_session_live_and_assured() from public, anon;
grant execute on function public.auth_session_live_and_assured() to authenticated;

-- ---------------------------------------------------------------------------
-- In front of every policy `authenticated` has
-- ---------------------------------------------------------------------------

-- Restrictive: it can only take rows away, never add them. `(select ...)` makes
-- it an InitPlan, evaluated once per statement rather than once per row.
-- Every table that has a permissive policy for `authenticated` today; a table
-- that gains one later needs the same line, and
-- tests/permissions/rls-live-session.test.ts fails until it has it.
do $$
declare
  target text;
begin
  for target in
    select distinct p.tablename
      from pg_policies p
     where p.schemaname = 'public'
       and p.permissive = 'PERMISSIVE'
       and 'authenticated' = any (p.roles)
     order by p.tablename
  loop
    execute format('drop policy if exists live_session_required on public.%I', target);
    execute format(
      'create policy live_session_required on public.%I as restrictive for all to authenticated '
      'using ((select public.auth_session_live_and_assured()))',
      target
    );
  end loop;
end
$$;
