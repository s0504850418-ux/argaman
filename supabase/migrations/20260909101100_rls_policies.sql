-- ARGAMAN — Row-Level Security.
--
-- This is the data-layer half of PERMISSION_MATRIX.md. The API-layer
-- authorization middleware is the other, independent half; the checklist is
-- explicit that neither alone is sufficient, so a bug in one does not become a
-- breach.
--
-- Writes: there is deliberately no INSERT, UPDATE or DELETE policy for
-- `authenticated` on any table. Every write goes through the Edge Functions
-- service layer, which runs as service_role after checking the matrix,
-- recording the audit entry and validating the state transition — none of
-- which a direct table write from a client could do. RLS being default-deny
-- means a client that tries anyway simply fails.
--
-- Reads: API_CONTRACTS.md section 1 allows simple, non-sensitive reads to go
-- straight through Supabase, so the SELECT policies below are a real
-- enforcement surface, not decoration. Each one has a positive, a negative and
-- a cross-tenant test in the permissions suite.

-- ---------------------------------------------------------------------------
-- Baseline grants
--
-- Start from nothing rather than from whatever the platform defaults happen to
-- be, then grant SELECT back where the matrix allows a direct read. RLS then
-- narrows those reads to the rows the caller may see.
-- ---------------------------------------------------------------------------
revoke all on all tables in schema public from anon, authenticated;
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;

do $$
declare
  table_name text;
begin
  for table_name in
    select tablename from pg_tables where schemaname = 'public'
  loop
    execute format('alter table public.%I enable row level security', table_name);
  end loop;
end
$$;

grant select on
  public.customers,
  public.sites,
  public.employees,
  public.customer_users,
  public.customer_user_site_access,
  public.plan_templates,
  public.site_plans,
  public.recurring_visit_patterns,
  public.visits,
  public.visit_assignments,
  public.waitlist_entries,
  public.tickets,
  public.ticket_attachments,
  public.ticket_status_history,
  public.sos_requests,
  public.sos_escalation_log,
  public.time_overages,
  public.overage_approvals,
  public.quotes,
  public.charges,
  public.payments,
  public.credit_notes,
  public.expenses,
  public.expense_categories,
  public.excel_import_batches,
  public.maintenance_checklist_templates,
  public.visit_checklist_instances,
  public.assets,
  public.notification_deliveries,
  public.internal_notes,
  public.audit_log
to authenticated;

-- business_events and idempotency_keys are server-side machinery with no
-- client-facing read. They keep RLS enabled and no policy, so nothing but
-- service_role can see them.

-- ---------------------------------------------------------------------------
-- Organisations and people
-- ---------------------------------------------------------------------------

create policy customers_select_staff on public.customers
  for select to authenticated
  using (
    public.auth_is_employee('owner_admin', 'senior_technician', 'office_staff')
    or (
      public.auth_is_employee('technician')
      and exists (
        select 1 from public.sites s
         where s.customer_id = customers.id
           and s.id in (select public.auth_technician_site_ids())
      )
    )
  );

-- A customer user sees their own organisation and no other.
create policy customers_select_own on public.customers
  for select to authenticated
  using (customers.id = public.auth_customer_id());

create policy sites_select on public.sites
  for select to authenticated
  using (public.auth_can_read_site(sites.id));

-- employees(R): owner_admin, senior_technician and office_staff. A technician
-- has no reason to browse the staff list, and no customer role ever does.
create policy employees_select_staff on public.employees
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'senior_technician', 'office_staff'));

-- Everyone may read their own employee record, which is what the app needs to
-- resolve the signed-in user.
create policy employees_select_self on public.employees
  for select to authenticated
  using (employees.auth_user_id = auth.uid());

create policy customer_users_select_staff on public.customer_users
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'office_staff'));

create policy customer_users_select_self on public.customer_users
  for select to authenticated
  using (customer_users.auth_user_id = auth.uid());

-- A primary_account_owner manages the users of their own organisation, so they
-- may list them. A site_employee may not.
create policy customer_users_select_own_org on public.customer_users
  for select to authenticated
  using (
    public.auth_is_account_owner()
    and customer_users.customer_id = public.auth_customer_id()
  );

create policy customer_user_site_access_select_staff on public.customer_user_site_access
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'office_staff'));

create policy customer_user_site_access_select_own on public.customer_user_site_access
  for select to authenticated
  using (
    customer_user_site_access.customer_user_id = public.auth_customer_user_id()
    or (
      public.auth_is_account_owner()
      and exists (
        select 1 from public.customer_users cu
         where cu.id = customer_user_site_access.customer_user_id
           and cu.customer_id = public.auth_customer_id()
      )
    )
  );

-- ---------------------------------------------------------------------------
-- Plans
-- ---------------------------------------------------------------------------

create policy plan_templates_select_staff on public.plan_templates
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'office_staff'));

create policy site_plans_select_staff on public.site_plans
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'office_staff'));

-- site_plans(R) on the customer side is the account owner only: a
-- site_employee has no financial visibility.
create policy site_plans_select_account_owner on public.site_plans
  for select to authenticated
  using (
    public.auth_is_account_owner()
    and site_plans.site_id in (select public.auth_customer_site_ids())
  );

create policy recurring_visit_patterns_select_staff on public.recurring_visit_patterns
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'office_staff'));

-- ---------------------------------------------------------------------------
-- Visits
-- ---------------------------------------------------------------------------

create policy visits_select on public.visits
  for select to authenticated
  using (public.auth_can_read_site(visits.site_id));

create policy visit_assignments_select_staff on public.visit_assignments
  for select to authenticated
  using (
    public.auth_is_employee('owner_admin', 'senior_technician', 'office_staff')
    or visit_assignments.employee_id = public.auth_employee_id()
  );

create policy waitlist_entries_select_staff on public.waitlist_entries
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'office_staff'));

-- ---------------------------------------------------------------------------
-- Tickets
-- ---------------------------------------------------------------------------

create policy tickets_select on public.tickets
  for select to authenticated
  using (public.auth_can_read_site(tickets.site_id));

create policy ticket_attachments_select on public.ticket_attachments
  for select to authenticated
  using (
    exists (
      select 1 from public.tickets t
       where t.id = ticket_attachments.ticket_id
         and public.auth_can_read_site(t.site_id)
    )
  );

-- Status history follows the ticket, but staff only: it is an audit surface,
-- and the customer app shows the current state rather than the trail.
create policy ticket_status_history_select_staff on public.ticket_status_history
  for select to authenticated
  using (
    public.auth_employee_id() is not null
    and exists (
      select 1 from public.tickets t
       where t.id = ticket_status_history.ticket_id
         and public.auth_can_read_site(t.site_id)
    )
  );

-- ---------------------------------------------------------------------------
-- SOS
-- ---------------------------------------------------------------------------

create policy sos_requests_select on public.sos_requests
  for select to authenticated
  using (
    -- A technician reaches an SOS through the request itself rather than
    -- through a visit assignment, because an SOS has no visit.
    (
      public.auth_is_employee('technician')
      and public.auth_employee_id() in (
        sos_requests.assigned_employee_id,
        sos_requests.claimed_by_employee_id,
        sos_requests.escalated_to_employee_id
      )
    )
    or (
      not public.auth_is_employee('technician')
      and public.auth_can_read_site(sos_requests.site_id)
    )
  );

create policy sos_escalation_log_select_staff on public.sos_escalation_log
  for select to authenticated
  using (
    public.auth_employee_id() is not null
    and exists (
      select 1 from public.sos_requests r
       where r.id = sos_escalation_log.sos_request_id
    )
    and public.auth_is_employee('owner_admin', 'senior_technician', 'office_staff')
  );

-- ---------------------------------------------------------------------------
-- Overages, approvals and quotes
-- ---------------------------------------------------------------------------

create policy time_overages_select_staff on public.time_overages
  for select to authenticated
  using (
    public.auth_is_employee('owner_admin', 'office_staff')
    or time_overages.created_by_employee_id = public.auth_employee_id()
  );

-- The account owner is the one who approves spend, so they must be able to see
-- what they are approving. A site_employee cannot.
create policy time_overages_select_account_owner on public.time_overages
  for select to authenticated
  using (
    public.auth_is_account_owner()
    and time_overages.site_id in (select public.auth_customer_site_ids())
  );

create policy overage_approvals_select_staff on public.overage_approvals
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'office_staff'));

create policy overage_approvals_select_account_owner on public.overage_approvals
  for select to authenticated
  using (
    public.auth_is_account_owner()
    and exists (
      select 1 from public.time_overages o
       where o.id = overage_approvals.time_overage_id
         and o.site_id in (select public.auth_customer_site_ids())
    )
  );

create policy quotes_select_staff on public.quotes
  for select to authenticated
  using (public.auth_is_employee('owner_admin', 'office_staff'));

-- ---------------------------------------------------------------------------
-- Finance
--
-- On the Argaman side every financial read is owner_admin and nobody else,
-- office_staff included. On the customer side it is the account owner, for
-- their own sites only.
-- ---------------------------------------------------------------------------

create policy charges_select_owner_admin on public.charges
  for select to authenticated
  using (public.auth_is_employee('owner_admin'));

create policy charges_select_account_owner on public.charges
  for select to authenticated
  using (
    public.auth_is_account_owner()
    and charges.site_id in (select public.auth_customer_site_ids())
  );

create policy payments_select_owner_admin on public.payments
  for select to authenticated
  using (public.auth_is_employee('owner_admin'));

create policy payments_select_account_owner on public.payments
  for select to authenticated
  using (
    public.auth_is_account_owner()
    and exists (
      select 1 from public.charges c
       where c.id = payments.charge_id
         and c.site_id in (select public.auth_customer_site_ids())
    )
  );

-- Credits reach the customer through the balance the account owner already
-- sees, computed server-side. They are not a resource a customer manages.
create policy credit_notes_select_owner_admin on public.credit_notes
  for select to authenticated
  using (public.auth_is_employee('owner_admin'));

create policy expenses_select_owner_admin on public.expenses
  for select to authenticated
  using (public.auth_is_employee('owner_admin'));

create policy expense_categories_select_owner_admin on public.expense_categories
  for select to authenticated
  using (public.auth_is_employee('owner_admin'));

create policy excel_import_batches_select_owner_admin on public.excel_import_batches
  for select to authenticated
  using (public.auth_is_employee('owner_admin'));

-- ---------------------------------------------------------------------------
-- Maintenance and assets
-- ---------------------------------------------------------------------------

-- Every employee, technicians included: a technician cannot fill in a
-- checklist they are not allowed to read.
create policy maintenance_checklist_templates_select_staff
  on public.maintenance_checklist_templates
  for select to authenticated
  using (public.auth_employee_id() is not null);

create policy visit_checklist_instances_select_staff on public.visit_checklist_instances
  for select to authenticated
  using (
    public.auth_employee_id() is not null
    and exists (
      select 1 from public.visits v
       where v.id = visit_checklist_instances.visit_id
         and public.auth_can_read_site(v.site_id)
    )
  );

create policy assets_select_staff on public.assets
  for select to authenticated
  using (
    public.auth_employee_id() is not null
    and public.auth_can_read_site(assets.site_id)
  );

-- ---------------------------------------------------------------------------
-- Notifications, notes and audit
-- ---------------------------------------------------------------------------

-- A recipient reads their own notifications and nobody else's.
create policy notification_deliveries_select_own on public.notification_deliveries
  for select to authenticated
  using (
    notification_deliveries.recipient_employee_id = public.auth_employee_id()
    or notification_deliveries.recipient_customer_user_id = public.auth_customer_user_id()
  );

-- Internal notes are invisible to every customer role. That is a hard rule
-- rather than a default, so the policy names employees explicitly instead of
-- relying on site scope to happen to exclude customers.
create policy internal_notes_select_staff on public.internal_notes
  for select to authenticated
  using (
    public.auth_is_employee('owner_admin', 'senior_technician', 'office_staff')
    and public.auth_can_read_site(internal_notes.site_id)
  );

create policy audit_log_select_owner_admin on public.audit_log
  for select to authenticated
  using (public.auth_is_employee('owner_admin'));
