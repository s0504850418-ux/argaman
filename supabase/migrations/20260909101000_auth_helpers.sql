-- ARGAMAN — identity resolution inside the database.
--
-- Every RLS policy in the next migration is written against these functions
-- rather than against auth.uid() directly, so "who is asking, and what may
-- they reach" is answered in exactly one place.
--
-- Three properties matter:
--
--   1. They are `security definer`, so resolving the caller does not itself
--      go through RLS and recurse.
--   2. They are `stable`, so Postgres evaluates them once per statement
--      instead of once per row.
--   3. A disabled or soft-deleted account resolves to NULL, which makes every
--      policy that depends on it fail closed. That is what satisfies "a
--      disabled employee's session is rejected on their next request, not
--      only at their next login" at the data layer as well as the API layer.

-- ---------------------------------------------------------------------------
-- Employee identity
-- ---------------------------------------------------------------------------
create or replace function public.auth_employee_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select e.id
    from public.employees e
   where e.auth_user_id = auth.uid()
     and e.status = 'active'
     and e.deleted_at is null
$$;

comment on function public.auth_employee_id() is
  'The calling employee, or NULL if the caller is not an active employee. NULL makes every dependent policy fail closed.';

create or replace function public.auth_employee_role()
returns public.employee_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select e.role
    from public.employees e
   where e.auth_user_id = auth.uid()
     and e.status = 'active'
     and e.deleted_at is null
$$;

create or replace function public.auth_is_employee(variadic roles public.employee_role[])
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  -- coalesce, not a bare comparison: for a caller who is not an employee the
  -- role is NULL, and NULL propagating into a policy expression turns
  -- `not auth_is_employee(...)` into NULL rather than true, which silently
  -- denies the customer-side branch of any policy written that way.
  select coalesce(public.auth_employee_role() = any (roles), false)
$$;

comment on function public.auth_is_employee(public.employee_role[]) is
  'True when the caller is an active employee holding one of the given roles. Never NULL, so it composes safely under NOT.';

create or replace function public.auth_tenant_boundary_override()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select e.tenant_boundary_override_enabled
       from public.employees e
      where e.auth_user_id = auth.uid()
        and e.status = 'active'
        and e.deleted_at is null),
    false
  )
$$;

comment on function public.auth_tenant_boundary_override() is
  'The hardened super-admin flag. Off by default; only owner_admin can carry it; every use is written to audit_log by the API layer.';

-- ---------------------------------------------------------------------------
-- Customer identity
-- ---------------------------------------------------------------------------
create or replace function public.auth_customer_user_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select cu.id
    from public.customer_users cu
   where cu.auth_user_id = auth.uid()
     and cu.status = 'active'
     and cu.deleted_at is null
$$;

create or replace function public.auth_customer_id()
returns uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select cu.customer_id
    from public.customer_users cu
   where cu.auth_user_id = auth.uid()
     and cu.status = 'active'
     and cu.deleted_at is null
$$;

create or replace function public.auth_customer_user_role()
returns public.customer_user_role
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select cu.role
    from public.customer_users cu
   where cu.auth_user_id = auth.uid()
     and cu.status = 'active'
     and cu.deleted_at is null
$$;

create or replace function public.auth_is_account_owner()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(public.auth_customer_user_role() = 'primary_account_owner', false)
$$;

-- ---------------------------------------------------------------------------
-- Site scope
-- ---------------------------------------------------------------------------

/**
 * The sites a technician may reach: those where they have a visit assignment.
 *
 * This is the concrete meaning of the matrix's "technician: sites with a visit
 * assigned to them". A technician who is taken off a visit stops being able to
 * read that site as soon as the assignment is removed.
 */
create or replace function public.auth_technician_site_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select distinct v.site_id
    from public.visit_assignments va
    join public.visits v on v.id = va.visit_id
   where va.employee_id = public.auth_employee_id()
     and va.deleted_at is null
     and v.deleted_at is null
$$;

/**
 * The sites a customer user may reach.
 *
 * A primary_account_owner reaches every site under their own customer, which
 * needs no access rows. A site_employee reaches only the sites explicitly
 * listed in customer_user_site_access. Both are bounded by the customer, so
 * neither can ever reach another organisation's site.
 */
create or replace function public.auth_customer_site_ids()
returns setof uuid
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select s.id
    from public.sites s
   where s.deleted_at is null
     and (
       (public.auth_customer_user_role() = 'primary_account_owner'
         and s.customer_id = public.auth_customer_id())
       or exists (
         select 1
           from public.customer_user_site_access a
          where a.customer_user_id = public.auth_customer_user_id()
            and a.site_id = s.id
       )
     )
$$;

/**
 * The single question every read policy asks: may the caller see this site at
 * all? Role-specific narrowing happens in the policy on top of this.
 */
create or replace function public.auth_can_read_site(target_site_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when public.auth_tenant_boundary_override() then true
    when public.auth_is_employee('owner_admin', 'senior_technician', 'office_staff') then true
    when public.auth_is_employee('technician')
      then target_site_id in (select public.auth_technician_site_ids())
    when public.auth_customer_user_id() is not null
      then target_site_id in (select public.auth_customer_site_ids())
    else false
  end
$$;

comment on function public.auth_can_read_site(uuid) is
  'Tenant gate for every read policy. Staff see the whole tenant, a technician sees only sites they are assigned to, a customer user sees only their own.';

grant execute on function public.auth_employee_id() to authenticated;
grant execute on function public.auth_employee_role() to authenticated;
grant execute on function public.auth_is_employee(public.employee_role[]) to authenticated;
grant execute on function public.auth_tenant_boundary_override() to authenticated;
grant execute on function public.auth_customer_user_id() to authenticated;
grant execute on function public.auth_customer_id() to authenticated;
grant execute on function public.auth_customer_user_role() to authenticated;
grant execute on function public.auth_is_account_owner() to authenticated;
grant execute on function public.auth_technician_site_ids() to authenticated;
grant execute on function public.auth_customer_site_ids() to authenticated;
grant execute on function public.auth_can_read_site(uuid) to authenticated;
