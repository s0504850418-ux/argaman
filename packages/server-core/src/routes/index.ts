import type { RouteDefinition } from '../router.ts';

import { attachmentRoutes } from './attachments.ts';
import { billingRoutes } from './billing.ts';
import { checklistRoutes } from './checklists.ts';
import { customerUserRoutes } from './customer-users.ts';
import { employeeRoutes } from './employees.ts';
import { expenseImportRoutes } from './expense-imports.ts';
import { expenseRoutes } from './expenses.ts';
import { financeRoutes } from './finance.ts';
import { financialDashboardRoutes } from './financial-dashboard.ts';
import { meRoutes } from './me.ts';
import { notificationRoutes } from './notifications.ts';
import { overageRoutes } from './overages.ts';
import { planRoutes } from './plans.ts';
import { quoteRoutes } from './quotes.ts';
import { schedulingRoutes } from './scheduling.ts';
import { searchRoutes } from './search.ts';
import { siteRoutes } from './sites.ts';
import { staffRecordRoutes } from './staff-records.ts';
import { sosRoutes } from './sos.ts';
import { ticketRoutes } from './tickets.ts';
import { visitRoutes } from './visits.ts';

export * from './attachments.ts';
export * from './billing.ts';
export * from './checklists.ts';
export * from './customer-users.ts';
export * from './employees.ts';
export * from './expense-imports.ts';
export * from './expenses.ts';
export * from './finance.ts';
export * from './financial-dashboard.ts';
export * from './me.ts';
export * from './notifications.ts';
export * from './overages.ts';
export * from './plans.ts';
export * from './quotes.ts';
export * from './scheduling.ts';
export * from './search.ts';
export * from './sites.ts';
export * from './staff-records.ts';
export * from './sos.ts';
export * from './tickets.ts';
export * from './visits.ts';

/** Every route the /api/v1 surface exposes. */
export const allRoutes = [
  ...meRoutes,
  ...siteRoutes,
  ...planRoutes,
  ...schedulingRoutes,
  ...sosRoutes,
  ...overageRoutes,
  ...quoteRoutes,
  ...notificationRoutes,
  ...searchRoutes,
  ...staffRecordRoutes,
  ...checklistRoutes,
  ...customerUserRoutes,
  ...financeRoutes,
  ...billingRoutes,
  ...expenseRoutes,
  ...expenseImportRoutes,
  ...financialDashboardRoutes,
  ...ticketRoutes,
  ...visitRoutes,
  ...attachmentRoutes,
  ...employeeRoutes,
] as RouteDefinition<never, never>[];
