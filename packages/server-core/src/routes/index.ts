import type { RouteDefinition } from '../router.ts';

import { attachmentRoutes } from './attachments.ts';
import { employeeRoutes } from './employees.ts';
import { meRoutes } from './me.ts';
import { siteRoutes } from './sites.ts';
import { ticketRoutes } from './tickets.ts';
import { visitRoutes } from './visits.ts';

export * from './attachments.ts';
export * from './employees.ts';
export * from './me.ts';
export * from './sites.ts';
export * from './tickets.ts';
export * from './visits.ts';

/** Every route the /api/v1 surface exposes. */
export const allRoutes = [
  ...meRoutes,
  ...siteRoutes,
  ...ticketRoutes,
  ...visitRoutes,
  ...attachmentRoutes,
  ...employeeRoutes,
] as RouteDefinition<never, never>[];
