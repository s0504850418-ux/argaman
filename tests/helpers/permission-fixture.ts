import type { Pool } from 'pg';

import type { CustomerUserRole, EmployeeRole } from '@argaman/shared-types';

import {
  addAfterPhoto,
  assignVisit,
  createCustomer,
  createCustomerUser,
  createEmployee,
  createPlanTemplate,
  createSite,
  createSitePlan,
  createSosRequest,
  createTicket,
  createVisit,
  truncateAll,
} from './factories.ts';

/**
 * The world the permission suite runs against.
 *
 * Two unrelated customers, each with its own site, users and work. Two of
 * everything is what makes a cross-tenant test meaningful: a policy that
 * accidentally returns every row still looks correct against a single tenant.
 *
 * The technician is assigned to tenant A's visit and nothing in tenant B, so
 * "own scope" and "cross tenant" are two different failures with two different
 * shapes.
 */
export interface PermissionWorld {
  employees: Record<EmployeeRole, { employeeId: string; authUserId: string }>;
  /** A technician with no assignments at all: own-scope with an empty scope. */
  unassignedTechnician: { employeeId: string; authUserId: string };
  disabledOwnerAdmin: { employeeId: string; authUserId: string };
  tenantA: TenantFixture;
  tenantB: TenantFixture;
}

export interface TenantFixture {
  label: string;
  customerId: string;
  siteId: string;
  sitePlanId: string;
  visitId: string;
  ticketId: string;
  sosRequestId: string;
  sosEscalationLogId: string;
  sosTreatmentId: string;
  chargeId: string;
  paymentId: string;
  creditNoteId: string;
  overageId: string;
  overageApprovalId: string;
  quoteId: string;
  internalNoteId: string;
  ticketAttachmentId: string;
  ticketStatusHistoryId: string;
  checklistTemplateId: string;
  checklistInstanceId: string;
  maintenancePlanRowId: string;
  maintenanceCompletionId: string;
  assetId: string;
  accountOwner: { customerUserId: string; authUserId: string };
  siteEmployee: { customerUserId: string; authUserId: string };
  customerUsers: Record<CustomerUserRole, { customerUserId: string; authUserId: string }>;
}

export async function buildPermissionWorld(pool: Pool): Promise<PermissionWorld> {
  await truncateAll(pool);

  const ownerAdmin = await createEmployee(pool, 'owner_admin', { fullName: 'Owner Admin' });
  const seniorTechnician = await createEmployee(pool, 'senior_technician', {
    fullName: 'Senior Technician',
  });
  const officeStaff = await createEmployee(pool, 'office_staff', { fullName: 'Office Staff' });
  const technician = await createEmployee(pool, 'technician', { fullName: 'Assigned Technician' });
  const unassignedTechnician = await createEmployee(pool, 'technician', {
    fullName: 'Unassigned Technician',
  });
  const disabledOwnerAdmin = await createEmployee(pool, 'owner_admin', {
    fullName: 'Disabled Owner Admin',
    status: 'disabled',
  });

  const tenantA = await buildTenant(pool, 'A', ownerAdmin.employeeId, technician.employeeId, {
    assignTechnician: true,
  });
  const tenantB = await buildTenant(pool, 'B', ownerAdmin.employeeId, seniorTechnician.employeeId, {
    assignTechnician: false,
  });

  return {
    employees: {
      owner_admin: ownerAdmin,
      senior_technician: seniorTechnician,
      office_staff: officeStaff,
      technician,
    },
    unassignedTechnician,
    disabledOwnerAdmin,
    tenantA,
    tenantB,
  };
}

async function buildTenant(
  pool: Pool,
  label: string,
  ownerAdminEmployeeId: string,
  technicianEmployeeId: string,
  options: { assignTechnician: boolean },
): Promise<TenantFixture> {
  const customerId = await createCustomer(pool, `Customer ${label}`);
  const siteId = await createSite(pool, customerId, `Site ${label}`);
  const templateId = await createPlanTemplate(pool, { name: `Template ${label}` });
  const sitePlanId = await createSitePlan(pool, siteId, ownerAdminEmployeeId, { templateId });

  const accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner', {
    fullName: `Account owner ${label}`,
  });
  const siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
    siteIds: [siteId],
    fullName: `Site employee ${label}`,
  });

  const visitId = await createVisit(pool, siteId, sitePlanId);
  if (options.assignTechnician) {
    await assignVisit(pool, visitId, technicianEmployeeId);
  }

  const ticketId = await createTicket(pool, siteId, {
    visitId,
    status: 'assigned_to_visit',
    createdByCustomerUserId: accountOwner.customerUserId,
    title: `Ticket ${label}`,
  });
  const ticketAttachmentId = await addAfterPhoto(pool, ticketId, technicianEmployeeId);

  const statusHistory = await pool.query<{ id: string }>(
    `insert into public.ticket_status_history
       (ticket_id, from_status, to_status, changed_by_type, changed_by_employee_id)
     values ($1, 'open', 'assigned_to_visit', 'employee', $2)
     returning id`,
    [ticketId, ownerAdminEmployeeId],
  );

  const sosRequestId = await createSosRequest(pool, siteId, technicianEmployeeId, {
    createdByCustomerUserId: accountOwner.customerUserId,
  });
  const escalationLog = await pool.query<{ id: string }>(
    `insert into public.sos_escalation_log (sos_request_id, event_type, new_state)
     values ($1, 'created', 'open')
     returning id`,
    [sosRequestId],
  );

  // The treatment stage (finding 4, 2026-10-01): one documented treatment.
  const sosTreatment = await pool.query<{ id: string }>(
    `insert into public.sos_treatments
       (sos_request_id, site_id, treated_by_employee_id, completed, note)
     values ($1, $2, $3, true, 'הוחלף מדחס') returning id`,
    [sosRequestId, siteId, technicianEmployeeId],
  );

  const overage = await pool.query<{ id: string }>(
    `insert into public.time_overages
       (visit_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason,
        created_by_employee_id, status, management_reviewed_by_employee_id,
        management_reviewed_at)
     values ($1, $2, 40, 250, $3, $4, 'management_reviewed', $5, now())
     returning id`,
    [visitId, siteId, `Overage ${label}`, technicianEmployeeId, ownerAdminEmployeeId],
  );

  const overageApproval = await pool.query<{ id: string }>(
    `insert into public.overage_approvals
       (time_overage_id, approval_channel, approved_by_customer_user_id, decision,
        rate_at_time_of_approval)
     values ($1, 'customer_digital', $2, 'approved', 250)
     returning id`,
    [overage.rows[0]!.id, accountOwner.customerUserId],
  );

  const quote = await pool.query<{ id: string }>(
    `insert into public.quotes (site_id, source, description, is_standard,
                                created_by_employee_id)
     values ($1, 'technician_identified', $2, true, $3)
     returning id`,
    [siteId, `Quote ${label}`, ownerAdminEmployeeId],
  );

  const charge = await pool.query<{ id: string }>(
    `insert into public.charges (site_id, charge_type, source_id, amount, vat_amount,
                                 plan_snapshot, billing_period_start, billing_period_end)
     values ($1, 'plan_monthly', $2, 1000, 180, '{"monthly_price": "1000.00"}'::jsonb,
             '2026-01-01', '2026-01-31')
     returning id`,
    [siteId, sitePlanId],
  );

  const payment = await pool.query<{ id: string }>(
    `insert into public.payments (charge_id, amount, method, recorded_by_employee_id)
     values ($1, 1180, 'bank_transfer', $2)
     returning id`,
    [charge.rows[0]!.id, ownerAdminEmployeeId],
  );
  await pool.query(`update public.charges set status = 'paid', paid_at = now() where id = $1`, [
    charge.rows[0]!.id,
  ]);

  const creditNote = await pool.query<{ id: string }>(
    `insert into public.credit_notes (site_id, related_charge_id, amount, reason,
                                      issued_by_employee_id)
     values ($1, $2, 100, $3, $4)
     returning id`,
    [siteId, charge.rows[0]!.id, `Goodwill ${label}`, ownerAdminEmployeeId],
  );

  const internalNote = await pool.query<{ id: string }>(
    `insert into public.internal_notes (site_id, body, created_by_employee_id)
     values ($1, $2, $3) returning id`,
    [siteId, `Internal note ${label}`, ownerAdminEmployeeId],
  );

  const checklistTemplate = await pool.query<{ id: string }>(
    `insert into public.maintenance_checklist_templates (name, items, created_by_employee_id)
     values ($1, '[{"key":"a","label":"Item"}]'::jsonb, $2)
     returning id`,
    [`Checklist ${label}`, ownerAdminEmployeeId],
  );

  const checklistInstance = await pool.query<{ id: string }>(
    `insert into public.visit_checklist_instances (visit_id, template_id)
     values ($1, $2) returning id`,
    [visitId, checklistTemplate.rows[0]!.id],
  );

  const maintenancePlanRow = await pool.query<{ id: string }>(
    `insert into public.site_maintenance_plan_rows
       (site_id, equipment_label, quantity, frequency_months, anchor_date,
        created_by_employee_id)
     values ($1, $2, 4, 3, '2026-01-01', $3) returning id`,
    [siteId, `Fridges ${label}`, ownerAdminEmployeeId],
  );
  const maintenanceCompletion = await pool.query<{ id: string }>(
    `insert into public.visit_maintenance_completions
       (plan_row_id, visit_id, site_id, due_date, completed_by_employee_id)
     values ($1, $2, $3, '2026-01-01', $4) returning id`,
    [maintenancePlanRow.rows[0]!.id, visitId, siteId, technicianEmployeeId],
  );

  const asset = await pool.query<{ id: string }>(
    `insert into public.assets (site_id, name) values ($1, $2) returning id`,
    [siteId, `Asset ${label}`],
  );

  return {
    label,
    customerId,
    siteId,
    sitePlanId,
    visitId,
    ticketId,
    ticketAttachmentId,
    ticketStatusHistoryId: statusHistory.rows[0]!.id,
    sosRequestId,
    sosEscalationLogId: escalationLog.rows[0]!.id,
    sosTreatmentId: sosTreatment.rows[0]!.id,
    chargeId: charge.rows[0]!.id,
    paymentId: payment.rows[0]!.id,
    creditNoteId: creditNote.rows[0]!.id,
    overageId: overage.rows[0]!.id,
    overageApprovalId: overageApproval.rows[0]!.id,
    quoteId: quote.rows[0]!.id,
    internalNoteId: internalNote.rows[0]!.id,
    checklistTemplateId: checklistTemplate.rows[0]!.id,
    checklistInstanceId: checklistInstance.rows[0]!.id,
    maintenancePlanRowId: maintenancePlanRow.rows[0]!.id,
    maintenanceCompletionId: maintenanceCompletion.rows[0]!.id,
    assetId: asset.rows[0]!.id,
    accountOwner,
    siteEmployee,
    customerUsers: {
      primary_account_owner: accountOwner,
      site_employee: siteEmployee,
    },
  };
}
