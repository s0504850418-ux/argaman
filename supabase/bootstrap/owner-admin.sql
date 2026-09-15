-- ARGAMAN — attach the first owner_admin of an environment.
--
-- For a new Staging or Production project, where no account exists yet that
-- could invite anybody. Run once, by the owner, in the Supabase dashboard's SQL
-- editor. See docs/STAGING_RUNBOOK.md step 8.
--
-- Before running it:
--
--   1. Authentication > Users > Invite user, with the owner's own real address.
--   2. Open the e-mailed link and choose a password (/auth/set-password). The
--      password is chosen by the person, in the browser, and never appears in
--      this script, in the repository or in any chat.
--   3. Replace the two values below, and only those.
--
-- What it does: finds that Supabase Auth user and gives it an active
-- owner_admin employee row, with an audit entry saying how the row came to
-- exist. It refuses, changing nothing, if the values were not filled in, if no
-- Auth user has the address, or if the address already belongs to an employee
-- (and the database itself refuses an address that belongs to a customer user).
-- Every other account is created afterwards from inside the application,
-- through invitations.

do $$
declare
  v_email constant text := 'REPLACE_WITH_OWNER_EMAIL';
  v_full_name constant text := 'REPLACE_WITH_OWNER_FULL_NAME';
  v_auth_user_id uuid;
  v_employee_id uuid;
begin
  if v_email = 'REPLACE_WITH_OWNER_EMAIL' or v_full_name = 'REPLACE_WITH_OWNER_FULL_NAME'
     or btrim(v_email) = '' or btrim(v_full_name) = '' then
    raise exception 'Fill in the owner''s e-mail address and full name at the top of this script first.';
  end if;

  select id into v_auth_user_id
    from auth.users
   where lower(email) = lower(btrim(v_email));

  if v_auth_user_id is null then
    raise exception 'No Supabase Auth user has the address %. Invite it first: Authentication > Users > Invite user.', v_email;
  end if;

  if exists (select 1 from public.employees where auth_user_id = v_auth_user_id) then
    raise exception 'The address % already belongs to an employee. Nothing was changed.', v_email;
  end if;

  insert into public.employees (auth_user_id, role, full_name, status)
  values (v_auth_user_id, 'owner_admin', btrim(v_full_name), 'active')
  returning id into v_employee_id;

  insert into public.audit_log (action, entity_type, entity_id, new_value)
  values (
    'employee.bootstrapped',
    'employees',
    v_employee_id,
    jsonb_build_object('role', 'owner_admin', 'via', 'supabase/bootstrap/owner-admin.sql')
  );

  raise notice 'owner_admin attached to %.', v_email;
end
$$;
