-- Minimal reproduction of the parts of a Supabase project that live outside
-- `supabase/migrations/` but that the application schema and its RLS policies
-- depend on: the `auth` schema, `auth.users`, the `auth.*()` claim helpers and
-- the four Postgres roles Supabase issues connections as.
--
-- This file is TEST INFRASTRUCTURE ONLY. It is applied to every database the
-- integration suite creates for itself — on its own ephemeral Postgres, and on
-- the server `supabase start` gives CI. A database the suite creates is new
-- even on a Supabase server: it is cloned from `template1`, and Supabase keeps
-- its real `auth` schema in the `postgres` database, so the new one has the
-- cluster's roles and none of `auth`. (Until CI first ran, this file was
-- applied to the ephemeral server only, and every migration touching
-- `auth.users` failed there.)
--
-- So every statement must be safe on both servers. Roles are cluster-wide and
-- already exist on Supabase; they are created only when absent, and a
-- membership is granted only when missing, because the `postgres` role on
-- Supabase's PostgreSQL 17 image is not a superuser and may not hold ADMIN
-- OPTION on roles it is merely a member of. Everything else is created inside
-- the new database, which the connecting role owns.
--
-- It deliberately contains no application tables. If a table belongs to
-- ARGAMAN it belongs in supabase/migrations/, so that what the tests exercise
-- is the same schema production gets.

-- A Supabase project ships pgcrypto pre-installed in its `extensions` schema,
-- owned by the platform; a fresh database on any server gets the same here.
-- Without the schema clause it would land in `public`, which no Supabase
-- project has, and the suite would then prove things about a layout that
-- exists nowhere else.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

-- ---------------------------------------------------------------------------
-- Roles
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then
    create role authenticator noinherit login password 'postgres';
  end if;
  if not exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    create role supabase_auth_admin nologin noinherit;
  end if;
end
$$;

-- Only what is missing. Re-granting an existing membership still requires
-- ADMIN OPTION, which a non-superuser connection may not have.
do $$
declare
  api_role text;
begin
  foreach api_role in array array['anon', 'authenticated', 'service_role'] loop
    if not pg_has_role('authenticator', api_role, 'member') then
      execute format('grant %I to authenticator', api_role);
    end if;
  end loop;
end
$$;

grant usage on schema public to anon, authenticated, service_role;
grant usage on schema extensions to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- auth schema
-- ---------------------------------------------------------------------------
create schema if not exists auth;
grant usage on schema auth to anon, authenticated, service_role;

-- Column set chosen to match the subset of Supabase's real auth.users that the
-- application and the seed script actually write, so seed.sql runs unchanged
-- against both this fixture and a real Supabase project.
create table if not exists auth.users (
  instance_id uuid default '00000000-0000-0000-0000-000000000000',
  id uuid primary key default gen_random_uuid(),
  aud varchar(255) default 'authenticated',
  role varchar(255) default 'authenticated',
  email text unique,
  phone text unique,
  encrypted_password text,
  email_confirmed_at timestamptz,
  phone_confirmed_at timestamptz,
  last_sign_in_at timestamptz,
  invited_at timestamptz,
  confirmation_token varchar(255) default '',
  confirmation_sent_at timestamptz,
  recovery_token varchar(255) default '',
  recovery_sent_at timestamptz,
  email_change_token_new varchar(255) default '',
  email_change varchar(255) default '',
  email_change_sent_at timestamptz,
  -- The remaining token columns GoTrue scans into Go strings. A NULL in any of
  -- them makes its admin user listing fail, so the seed writes '' to all eight
  -- and they exist here too.
  email_change_token_current varchar(255) default '',
  phone_change varchar(255) default '',
  phone_change_token varchar(255) default '',
  reauthentication_token varchar(255) default '',
  is_super_admin boolean,
  raw_app_meta_data jsonb not null default '{}'::jsonb,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  banned_until timestamptz,
  deleted_at timestamptz
);

create table if not exists auth.identities (
  provider_id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  identity_data jsonb not null,
  provider text not null,
  last_sign_in_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (provider, provider_id)
);

-- The sessions Supabase Auth issues tokens for. A signed-in device holds one
-- row here; signing out, a password change and "every device" delete rows,
-- and the refresh tokens go with them (GoTrue v2.197.0, the version on
-- Staging: `models.Logout`, `LogoutSession`, `LogoutAllExceptMe`). The API
-- checks the token's `session_id` claim against this table on every request
-- (packages/server-core/src/session.ts), so the suite needs it. The column set
-- is Supabase's own minus the OAuth-server columns nothing here reads, and the
-- level type is the enum Supabase declares.
do $$
begin
  if not exists (
    select 1 from pg_type t join pg_namespace n on n.oid = t.typnamespace
     where n.nspname = 'auth' and t.typname = 'aal_level'
  ) then
    create type auth.aal_level as enum ('aal1', 'aal2', 'aal3');
  end if;
end
$$;

create table if not exists auth.sessions (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  factor_id uuid,
  aal auth.aal_level,
  not_after timestamptz,
  refreshed_at timestamp,
  user_agent text,
  ip inet,
  tag text
);

create index if not exists sessions_user_id_idx on auth.sessions (user_id);

-- Supabase Auth's second factors (Doc 2 §19.2). The server reads this table to
-- decide whether a management session at aal1 must answer a factor
-- (packages/server-core/src/mfa.ts). Modelled with Supabase's own enum types
-- and values, as seen on Staging on 2026-09-27, and with the non-credential
-- columns only: the application never selects `secret`, so a fixture that
-- has none cannot hide a query that would.
do $$
begin
  if to_regtype('auth.factor_type') is null then
    create type auth.factor_type as enum ('totp', 'webauthn', 'phone', 'recovery_code');
  end if;
  if to_regtype('auth.factor_status') is null then
    create type auth.factor_status as enum ('unverified', 'verified');
  end if;
end
$$;

create table if not exists auth.mfa_factors (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  friendly_name text,
  factor_type auth.factor_type not null,
  status auth.factor_status not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists mfa_factors_user_id_idx on auth.mfa_factors (user_id);

-- ---------------------------------------------------------------------------
-- Claim helpers, matching Supabase's definitions.
--
-- The session GUC `request.jwt.claims` is what PostgREST sets from the verified
-- JWT. The test harness sets the same GUC, so a policy written against
-- auth.uid() is exercised exactly as it will be in production.
-- ---------------------------------------------------------------------------
create or replace function auth.jwt()
returns jsonb
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')
  )::jsonb
$$;

create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;

create or replace function auth.role()
returns text
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;

create or replace function auth.email()
returns text
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.email', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email')
  )::text
$$;

grant execute on function auth.jwt() to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant execute on function auth.role() to anon, authenticated, service_role;
grant execute on function auth.email() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The platform's default privileges on new tables
--
-- A hosted Supabase project hands both client roles four privileges on every
-- table the migration role creates in `public`. Read on Staging, 2026-09-27:
--   pg_default_acl (postgres, public, tables) =
--     {anon=Dxtm/postgres, authenticated=Dxtm/postgres, service_role=arwdDxtm/postgres}
-- i.e. TRUNCATE, REFERENCES, TRIGGER and (PostgreSQL 17) MAINTAIN. Without
-- this a fresh test database starts with none of them, and a migration that
-- forgets to take them back passes here and ships them. Granted by the
-- connecting role for itself, which is the role that then runs the
-- migrations, exactly as on the platform.
-- ---------------------------------------------------------------------------
alter default privileges in schema public
  grant truncate, references, trigger on tables to anon, authenticated;

do $$
begin
  if current_setting('server_version_num')::integer >= 170000 then
    execute 'alter default privileges in schema public grant maintain on tables to anon, authenticated';
  end if;
end
$$;
