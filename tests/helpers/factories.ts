import { randomUUID } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';

import type {
  CustomerUserRole,
  EmployeeRole,
  TicketStatus,
  VisitStatus,
} from '@argaman/shared-types';

/**
 * Fixture builders for the integration and permission suites.
 *
 * They insert through the same schema the application uses — real constraints,
 * real triggers — so a fixture that would be impossible in production fails
 * here rather than propping up a test that proves nothing.
 */

export type Db = Pool | PoolClient;

export interface SeededTenant {
  customerId: string;
  siteId: string;
  ownerAuthUserId: string;
  ownerCustomerUserId: string;
  employeeAuthUserId: string;
  siteEmployeeCustomerUserId: string;
  planTemplateId: string;
  sitePlanId: string;
}

export async function createAuthUser(db: Db, email?: string): Promise<string> {
  const id = randomUUID();
  await db.query(`insert into auth.users (id, email) values ($1, $2)`, [
    id,
    email ?? `${id}@example.test`,
  ]);
  return id;
}

export async function createEmployee(
  db: Db,
  role: EmployeeRole,
  options: { fullName?: string; status?: 'active' | 'disabled'; override?: boolean } = {},
): Promise<{ employeeId: string; authUserId: string }> {
  const authUserId = await createAuthUser(db);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.employees
       (auth_user_id, role, full_name, status, tenant_boundary_override_enabled)
     values ($1, $2, $3, $4, $5)
     returning id`,
    [
      authUserId,
      role,
      options.fullName ?? `${role} fixture`,
      options.status ?? 'active',
      options.override ?? false,
    ],
  );
  return { employeeId: rows[0]!.id, authUserId };
}

export async function createCustomer(db: Db, name = 'Fixture Customer'): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.customers (name) values ($1) returning id`,
    [name],
  );
  return rows[0]!.id;
}

export async function createSite(
  db: Db,
  customerId: string,
  name = 'Fixture Site',
  /** Only worth passing where the address itself is what a case is about. */
  address?: string,
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.sites (customer_id, name, address, service_area)
     values ($1, $2, $3, 'Jerusalem') returning id`,
    [customerId, name, address ?? `${name} address`],
  );
  return rows[0]!.id;
}

export async function createCustomerUser(
  db: Db,
  customerId: string,
  role: CustomerUserRole,
  options: { siteIds?: string[]; fullName?: string } = {},
): Promise<{ customerUserId: string; authUserId: string }> {
  const authUserId = await createAuthUser(db);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.customer_users (customer_id, auth_user_id, role, full_name)
     values ($1, $2, $3, $4) returning id`,
    [customerId, authUserId, role, options.fullName ?? `${role} fixture`],
  );
  const customerUserId = rows[0]!.id;

  for (const siteId of options.siteIds ?? []) {
    await db.query(
      `insert into public.customer_user_site_access (customer_user_id, site_id) values ($1, $2)`,
      [customerUserId, siteId],
    );
  }

  return { customerUserId, authUserId };
}

export async function createPlanTemplate(
  db: Db,
  options: { name?: string; monthlyPrice?: string; visitsPerMonth?: number } = {},
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.plan_templates (name, visits_per_month, hours_per_visit, monthly_price)
     values ($1, $2, $3, $4) returning id`,
    [
      options.name ?? `Template ${randomUUID().slice(0, 8)}`,
      options.visitsPerMonth ?? 4,
      '3.00',
      options.monthlyPrice ?? '2400.00',
    ],
  );
  return rows[0]!.id;
}

export async function createSitePlan(
  db: Db,
  siteId: string,
  createdByEmployeeId: string,
  options: {
    templateId?: string | null;
    validFrom?: string;
    validTo?: string | null;
    monthlyPrice?: string;
    planType?: 'standard' | 'frozen';
    minVisitsGuaranteed?: number | null;
    visitsPerMonth?: number;
    /** The package's emergency rate. Null is a package with no SOS terms set. */
    sosHourlyRate?: string | null;
  } = {},
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.site_plans
       (site_id, based_on_template_id, plan_type, visits_per_month, hours_per_visit,
        monthly_price, sos_hourly_rate, min_visits_guaranteed, valid_from, valid_to, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     returning id`,
    [
      siteId,
      options.templateId ?? null,
      options.planType ?? 'standard',
      options.visitsPerMonth ?? 4,
      '3.00',
      options.monthlyPrice ?? '2400.00',
      // Fixtures carry a rate by default so a case about something else does
      // not accidentally exercise the no-rate refusal.
      options.sosHourlyRate === undefined ? '400.00' : options.sosHourlyRate,
      options.minVisitsGuaranteed ?? null,
      options.validFrom ?? '2026-01-01',
      options.validTo ?? null,
      createdByEmployeeId,
    ],
  );
  return rows[0]!.id;
}

export async function createVisit(
  db: Db,
  siteId: string,
  sitePlanId: string,
  options: { scheduledDate?: string; status?: VisitStatus } = {},
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.visits
       (site_id, site_plan_id, scheduled_date, scheduled_start_time,
        planned_duration_minutes, status)
     values ($1, $2, $3, '09:00', 180, $4)
     returning id`,
    [siteId, sitePlanId, options.scheduledDate ?? '2026-03-01', options.status ?? 'scheduled'],
  );
  return rows[0]!.id;
}

export async function assignVisit(
  db: Db,
  visitId: string,
  employeeId: string,
  role: 'primary' | 'assisting' = 'primary',
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.visit_assignments (visit_id, employee_id, role_on_visit)
     values ($1, $2, $3) returning id`,
    [visitId, employeeId, role],
  );
  return rows[0]!.id;
}

export async function createTicket(
  db: Db,
  siteId: string,
  options: {
    visitId?: string | null;
    status?: TicketStatus;
    createdByCustomerUserId?: string;
    createdByEmployeeId?: string;
    title?: string;
    clientChangeId?: string;
  } = {},
): Promise<string> {
  const byCustomer = options.createdByCustomerUserId != null;
  const { rows } = await db.query<{ id: string }>(
    `insert into public.tickets
       (site_id, visit_id, title, status, created_by_type,
        created_by_customer_user_id, created_by_employee_id, client_change_id)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     returning id`,
    [
      siteId,
      options.visitId ?? null,
      options.title ?? 'Fixture ticket',
      options.status ?? 'open',
      byCustomer ? 'customer_user' : 'employee',
      options.createdByCustomerUserId ?? null,
      options.createdByEmployeeId ?? null,
      options.clientChangeId ?? null,
    ],
  );
  return rows[0]!.id;
}

export async function addAfterPhoto(
  db: Db,
  ticketId: string,
  uploadedByEmployeeId: string,
  uploadStatus: 'pending' | 'uploaded' | 'failed' = 'uploaded',
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.ticket_attachments
       (ticket_id, uploaded_by_employee_id, file_path, file_type, file_size_bytes,
        tag, upload_status, uploaded_at)
     values ($1, $2, $3, 'image/jpeg', 1024, 'after', $4, $5)
     returning id`,
    [
      ticketId,
      uploadedByEmployeeId,
      `tickets/${ticketId}/${randomUUID()}.jpg`,
      uploadStatus,
      uploadStatus === 'uploaded' ? new Date() : null,
    ],
  );
  return rows[0]!.id;
}

export async function createSosRequest(
  db: Db,
  siteId: string,
  assignedEmployeeId: string,
  options: { createdByCustomerUserId?: string; createdByEmployeeId?: string } = {},
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.sos_requests
       (site_id, assigned_employee_id, arrival_target_at,
        created_by_customer_user_id, created_by_employee_id)
     values ($1, $2, now() + interval '3 hours', $3, $4)
     returning id`,
    [
      siteId,
      assignedEmployeeId,
      options.createdByCustomerUserId ?? null,
      options.createdByEmployeeId ?? (options.createdByCustomerUserId ? null : assignedEmployeeId),
    ],
  );
  return rows[0]!.id;
}

/** A complete, self-consistent tenant: customer, site, users, plan. */
export async function seedTenant(
  db: Db,
  ownerAdminEmployeeId: string,
  label = 'A',
): Promise<SeededTenant> {
  const customerId = await createCustomer(db, `Customer ${label}`);
  const siteId = await createSite(db, customerId, `Site ${label}`);
  const planTemplateId = await createPlanTemplate(db, { name: `Template ${label}` });
  const sitePlanId = await createSitePlan(db, siteId, ownerAdminEmployeeId, {
    templateId: planTemplateId,
  });

  const owner = await createCustomerUser(db, customerId, 'primary_account_owner', {
    fullName: `Owner ${label}`,
  });
  const siteEmployee = await createCustomerUser(db, customerId, 'site_employee', {
    siteIds: [siteId],
    fullName: `Site employee ${label}`,
  });

  return {
    customerId,
    siteId,
    ownerAuthUserId: owner.authUserId,
    ownerCustomerUserId: owner.customerUserId,
    employeeAuthUserId: siteEmployee.authUserId,
    siteEmployeeCustomerUserId: siteEmployee.customerUserId,
    planTemplateId,
    sitePlanId,
  };
}

/** Truncates every application table, leaving the schema in place. */
export async function truncateAll(db: Db): Promise<void> {
  await db.query(`
    do $$
    declare
      statement text;
    begin
      select 'truncate table ' || string_agg(format('%I.%I', schemaname, tablename), ', ')
             || ' restart identity cascade'
        into statement
        from pg_tables
       where schemaname = 'public';
      if statement is not null then
        execute statement;
      end if;
    end
    $$;
  `);
  await db.query('delete from auth.users');
}

export interface LeadOptions {
  businessName?: string;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  source?: string;
  stage?: string;
  assignedEmployeeId?: string | null;
  /** An ISO instant, or null for a lead nobody has scheduled a follow-up on. */
  nextFollowUpAt?: string | null;
  lostReason?: string | null;
}

/**
 * A lead, inserted through the same constraints the API writes through.
 *
 * `won_at` and `lost_at` are filled in from the stage rather than taken as
 * options, because the table refuses a won lead with no timestamp and a lost
 * one with no reason — a fixture that could produce either would prop up a
 * test proving nothing.
 */
export async function createLead(db: Db, createdByEmployeeId: string, options: LeadOptions = {}) {
  const stage = options.stage ?? 'new';
  const { rows } = await db.query<{ id: string }>(
    `insert into public.leads
       (business_name, contact_name, phone, email, source, stage, assigned_employee_id,
        next_follow_up_at, lost_reason, won_at, lost_at, created_by_employee_id)
     values ($1, $2, $3, $4, $5::public.lead_source, $6::public.lead_stage, $7,
             $8::timestamptz, $9,
             case when $6 = 'won' then now() end,
             case when $6 = 'lost' then now() end,
             $10)
     returning id`,
    [
      options.businessName ?? `Lead ${randomUUID().slice(0, 8)}`,
      options.contactName ?? 'איש קשר',
      options.phone ?? '052-5551234',
      options.email ?? null,
      options.source ?? 'phone',
      stage,
      options.assignedEmployeeId ?? null,
      options.nextFollowUpAt ?? null,
      options.lostReason ?? (stage === 'lost' ? 'בחרו בספק אחר' : null),
      createdByEmployeeId,
    ],
  );
  return rows[0]!.id;
}
