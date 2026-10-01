import type { RouteDefinition } from '../router.ts';

import { attachmentRoutes } from './attachments.ts';
import { billingRoutes } from './billing.ts';
import { businessSummaryRoutes } from './business-summary.ts';
import { maintenancePlanRoutes } from './maintenance-plans.ts';
import { opsSummaryRoutes } from './ops-summary.ts';
import { catalogWorkRoutes } from './catalog-work.ts';
import { checklistRoutes } from './checklists.ts';
import { contractTermsRoutes } from './contract-terms.ts';
import { crmDashboardRoutes } from './crm-dashboard.ts';
import { customerPaymentTermsRoutes } from './customer-payment-terms.ts';
import { customerUserRoutes } from './customer-users.ts';
import { customerRoutes } from './customers.ts';
import { deviceTokenRoutes } from './device-tokens.ts';
import { employeeRoutes } from './employees.ts';
import { expenseImportRoutes } from './expense-imports.ts';
import { expenseReadRoutes, expenseRoutes } from './expenses.ts';
import { financeRoutes } from './finance.ts';
import { financialDashboardRoutes } from './financial-dashboard.ts';
import { identityRoutes } from './identity.ts';
import { leadImportRoutes } from './lead-imports.ts';
import { leadRoutes } from './leads.ts';
import { meRoutes } from './me.ts';
import { mfaRoutes } from './mfa.ts';
import { notificationRoutes } from './notifications.ts';
import { offlineReconciliationRoutes } from './offline-reconciliation.ts';
import { overageRoutes } from './overages.ts';
import { maintenanceCatalogRoutes } from './maintenance-catalog.ts';
import { planTemplateRoutes } from './plan-templates.ts';
import { planRoutes } from './plans.ts';
import { portalRoutes } from './portal.ts';
import { quoteRoutes } from './quotes.ts';
import { schedulingRoutes } from './scheduling.ts';
import { searchRoutes } from './search.ts';
import { impersonationRoutes } from './impersonation.ts';
import { salaryRoutes } from './salaries.ts';
import { siteRoutes } from './sites.ts';
import { staffRecordRoutes } from './staff-records.ts';
import { sosRoutes } from './sos.ts';
import { profileRoutes } from './profile.ts';
import { teamDirectoryRoutes } from './team-directory.ts';
import { technicianHourCostRoutes } from './technician-hour-cost.ts';
import { ticketRoutes } from './tickets.ts';
import { visitRoutes } from './visits.ts';

export * from './attachments.ts';
export * from './billing.ts';
export * from './catalog-work.ts';
export * from './checklists.ts';
export * from './contract-terms.ts';
export * from './crm-dashboard.ts';
export * from './customer-payment-terms.ts';
export * from './customer-users.ts';
export * from './customers.ts';
export * from './device-tokens.ts';
export * from './employees.ts';
export * from './expense-imports.ts';
export * from './expenses.ts';
export * from './finance.ts';
export * from './financial-dashboard.ts';
export * from './identity.ts';
export * from './lead-imports.ts';
export * from './leads.ts';
export * from './me.ts';
export * from './mfa.ts';
export * from './notifications.ts';
export * from './offline-reconciliation.ts';
export * from './overages.ts';
export * from './maintenance-catalog.ts';
export * from './maintenance-plans.ts';
export * from './plan-templates.ts';
export * from './plans.ts';
export * from './portal.ts';
export * from './quotes.ts';
export * from './impersonation.ts';
export * from './salaries.ts';
export * from './scheduling.ts';
export * from './search.ts';
export * from './sites.ts';
export * from './staff-records.ts';
export * from './sos.ts';
export * from './profile.ts';
export * from './team-directory.ts';
export * from './technician-hour-cost.ts';
export * from './tickets.ts';
export * from './visits.ts';

/** Every route the /api/v1 surface exposes. */
export const allRoutes = [
  ...meRoutes,
  ...profileRoutes,
  ...impersonationRoutes,
  ...mfaRoutes,
  ...siteRoutes,
  ...customerRoutes,
  ...planRoutes,
  ...planTemplateRoutes,
  ...maintenancePlanRoutes,
  ...maintenanceCatalogRoutes,
  ...schedulingRoutes,
  // Before sosRoutes: /sos/arrival-commitment must not be read as /sos/:id.
  ...contractTermsRoutes,
  ...customerPaymentTermsRoutes,
  ...catalogWorkRoutes,
  ...sosRoutes,
  ...overageRoutes,
  ...quoteRoutes,
  ...leadRoutes,
  ...leadImportRoutes,
  ...crmDashboardRoutes,
  ...deviceTokenRoutes,
  ...identityRoutes,
  ...notificationRoutes,
  ...searchRoutes,
  ...staffRecordRoutes,
  ...checklistRoutes,
  ...customerUserRoutes,
  ...financeRoutes,
  ...billingRoutes,
  ...expenseRoutes,
  ...expenseImportRoutes,
  // After the import routes: `/expenses/:id` would otherwise answer `/expenses/imports`.
  ...expenseReadRoutes,
  ...technicianHourCostRoutes,
  ...financialDashboardRoutes,
  ...salaryRoutes,
  ...businessSummaryRoutes,
  ...opsSummaryRoutes,
  ...ticketRoutes,
  ...visitRoutes,
  // The customer portal's own answers and documents (round 2a item 8).
  ...portalRoutes,
  ...attachmentRoutes,
  ...employeeRoutes,
  ...teamDirectoryRoutes,
  ...offlineReconciliationRoutes,
] as RouteDefinition<never, never>[];
