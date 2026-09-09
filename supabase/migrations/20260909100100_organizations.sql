-- ARGAMAN — organisations, sites, people. ERD.md sections 1 and 2.
--
-- The tenant unit is the SITE, not the customer. Contracts, plans, visits,
-- tickets and billing all attach to `site_id`. `customers` is the
-- organisational umbrella above it, and exists so one business with several
-- branches has one identity and one set of user accounts.

-- ---------------------------------------------------------------------------
-- customers — the business/network. NOT the billing unit.
-- ---------------------------------------------------------------------------
create table public.customers (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  legal_name text,
  status public.customer_status not null default 'active',
  -- Public-facing free text. Anything internal belongs in `internal_notes`,
  -- which no customer role can ever read.
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint customers_name_not_blank check (length(btrim(name)) > 0)
);

comment on table public.customers is
  'The customer business or network. Organisational umbrella only — plans, visits and billing hang off sites.';
comment on column public.customers.notes is
  'Customer-visible free text. Internal remarks belong in internal_notes.';

create trigger customers_set_updated_at
  before update on public.customers
  for each row execute function public.set_updated_at();

create index customers_status_idx on public.customers (status) where deleted_at is null;
create index customers_name_trgm_idx on public.customers (lower(name)) where deleted_at is null;

-- ---------------------------------------------------------------------------
-- sites — the billing and operational unit, one per branch.
-- ---------------------------------------------------------------------------
create table public.sites (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers (id) on delete restrict,
  name text not null,
  address text not null,
  status public.site_status not null default 'active',
  -- MVP: free text, Jerusalem only. Becomes a FK to a territories table when
  -- more than one territory exists.
  service_area text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint sites_name_not_blank check (length(btrim(name)) > 0),
  constraint sites_address_not_blank check (length(btrim(address)) > 0)
);

comment on table public.sites is
  'The tenant unit. Every RLS policy in this schema resolves to a site_id, directly or through one join.';

create trigger sites_set_updated_at
  before update on public.sites
  for each row execute function public.set_updated_at();

create index sites_customer_id_idx on public.sites (customer_id) where deleted_at is null;
create index sites_status_idx on public.sites (status) where deleted_at is null;
create index sites_name_idx on public.sites (lower(name)) where deleted_at is null;

-- ---------------------------------------------------------------------------
-- employees — Argaman staff.
-- ---------------------------------------------------------------------------
create table public.employees (
  id uuid primary key default gen_random_uuid(),
  auth_user_id uuid not null unique references auth.users (id) on delete restrict,
  role public.employee_role not null,
  full_name text not null,
  phone text,
  territory text,
  status public.employee_status not null default 'active',
  /*
   * Super-admin tenant-boundary override (Doc 2 section 19.18). Off by
   * default, meaningful only for owner_admin, and every request made with it
   * enabled is written to audit_log. A plain admin role must never become a
   * general bypass of the security layers by accident, so this is a separate
   * flag rather than an implication of the role.
   */
  tenant_boundary_override_enabled boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint employees_full_name_not_blank check (length(btrim(full_name)) > 0),
  constraint employees_override_is_owner_admin_only
    check (tenant_boundary_override_enabled = false or role = 'owner_admin')
);

comment on table public.employees is 'Argaman staff, one row per person, linked to a Supabase auth identity.';
comment on column public.employees.tenant_boundary_override_enabled is
  'Hardened super-admin flag. Off by default; only owner_admin may carry it; every use is audited.';

create trigger employees_set_updated_at
  before update on public.employees
  for each row execute function public.set_updated_at();

create index employees_role_idx on public.employees (role) where deleted_at is null;
create index employees_status_idx on public.employees (status) where deleted_at is null;

-- ---------------------------------------------------------------------------
-- customer_users — people on the customer side.
-- ---------------------------------------------------------------------------
create table public.customer_users (
  id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers (id) on delete restrict,
  auth_user_id uuid not null unique references auth.users (id) on delete restrict,
  role public.customer_user_role not null,
  full_name text not null,
  phone text,
  email text,
  status public.customer_user_status not null default 'active',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint customer_users_full_name_not_blank check (length(btrim(full_name)) > 0)
);

comment on table public.customer_users is
  'Customer-side users. A primary_account_owner manages the site_employee accounts of their own organisation.';

create trigger customer_users_set_updated_at
  before update on public.customer_users
  for each row execute function public.set_updated_at();

create index customer_users_customer_id_idx on public.customer_users (customer_id)
  where deleted_at is null;
create index customer_users_role_idx on public.customer_users (role) where deleted_at is null;

-- ---------------------------------------------------------------------------
-- customer_user_site_access — which sites a customer user may reach.
--
-- A primary_account_owner implicitly reaches every site under their customer,
-- so no rows are required for them. A site_employee reaches only the sites
-- listed here. This table is the anchor for every customer-side RLS policy.
-- ---------------------------------------------------------------------------
create table public.customer_user_site_access (
  id uuid primary key default gen_random_uuid(),
  customer_user_id uuid not null references public.customer_users (id) on delete cascade,
  site_id uuid not null references public.sites (id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customer_user_site_access_unique unique (customer_user_id, site_id)
);

comment on table public.customer_user_site_access is
  'Explicit site access for customer users. primary_account_owner access is implicit through customers.id and needs no row here.';

create trigger customer_user_site_access_set_updated_at
  before update on public.customer_user_site_access
  for each row execute function public.set_updated_at();

create index customer_user_site_access_site_id_idx on public.customer_user_site_access (site_id);

/*
 * A site_employee must not be granted access to a site belonging to a
 * different customer. The join alone cannot express that, so it is enforced
 * here: an access row is only valid when the user and the site sit under the
 * same customer. This closes a cross-tenant path that would otherwise be one
 * mistaken insert away.
 */
create or replace function public.enforce_site_access_within_customer()
returns trigger
language plpgsql
as $$
declare
  user_customer_id uuid;
  site_customer_id uuid;
begin
  select customer_id into user_customer_id
    from public.customer_users where id = new.customer_user_id;
  select customer_id into site_customer_id
    from public.sites where id = new.site_id;

  if user_customer_id is null or site_customer_id is null then
    raise exception 'customer_user_site_access references a missing customer_user or site'
      using errcode = 'foreign_key_violation';
  end if;

  if user_customer_id <> site_customer_id then
    raise exception
      'Cross-tenant access denied: customer_user % belongs to customer %, site % belongs to customer %.',
      new.customer_user_id, user_customer_id, new.site_id, site_customer_id
      using errcode = 'raise_exception';
  end if;

  return new;
end;
$$;

create trigger customer_user_site_access_same_customer
  before insert or update on public.customer_user_site_access
  for each row execute function public.enforce_site_access_within_customer();

/*
 * One auth identity is either Argaman staff or a customer user, never both.
 *
 * The API middleware resolves a JWT to exactly one actor before any handler
 * runs (API_CONTRACTS.md section 3). If a single identity could match both
 * tables that resolution becomes ambiguous, and the ambiguity resolves in
 * whichever direction the query happens to order — which is how a customer
 * ends up holding staff permissions. Making it impossible at the schema level
 * removes the question.
 */
create or replace function public.enforce_exclusive_auth_identity()
returns trigger
language plpgsql
as $$
begin
  if tg_table_name = 'employees' then
    if exists (select 1 from public.customer_users where auth_user_id = new.auth_user_id) then
      raise exception
        'Auth identity % already belongs to a customer user and cannot also be an employee.',
        new.auth_user_id
        using errcode = 'unique_violation',
              constraint = 'employees_auth_identity_is_exclusive';
    end if;
  else
    if exists (select 1 from public.employees where auth_user_id = new.auth_user_id) then
      raise exception
        'Auth identity % already belongs to an employee and cannot also be a customer user.',
        new.auth_user_id
        using errcode = 'unique_violation',
              constraint = 'customer_users_auth_identity_is_exclusive';
    end if;
  end if;
  return new;
end;
$$;

comment on function public.enforce_exclusive_auth_identity() is
  'Keeps actor resolution unambiguous: an auth identity is staff or customer, never both.';

create trigger employees_auth_identity_is_exclusive
  before insert or update of auth_user_id on public.employees
  for each row execute function public.enforce_exclusive_auth_identity();

create trigger customer_users_auth_identity_is_exclusive
  before insert or update of auth_user_id on public.customer_users
  for each row execute function public.enforce_exclusive_auth_identity();
