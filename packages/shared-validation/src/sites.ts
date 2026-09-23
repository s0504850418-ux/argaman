import { z } from 'zod';

import { CUSTOMER_STATUSES, SITE_STATUSES } from '@argaman/shared-types';

import {
  clientChangeIdSchema,
  nonEmptyText,
  optionalText,
  paginationSchema,
  uuidSchema,
} from './primitives.ts';

/**
 * Site request schemas.
 *
 * `GET /sites` is one resource with two audiences (API_CONTRACTS.md section
 * 4): staff read every site in the tenant, a customer user reads the sites
 * their access list allows. The query shape is the same for both — the scope
 * difference is decided server-side from the actor, never from a parameter,
 * because a parameter is something a caller can change.
 */

export const listSitesQuerySchema = paginationSchema.extend({
  customer_id: uuidSchema.nullish(),
  status: z.enum(SITE_STATUSES).nullish(),
});

export type ListSitesQuery = z.infer<typeof listSitesQuerySchema>;

/**
 * Adding a customer and a site without a lead (owner decision, 2026-09-23).
 *
 * The same fields conversion takes, minus the lead: either an existing
 * customer is named or a new one is described. Exactly what `POST
 * /leads/:id/convert` does, through the same set-up function.
 */
export const createSiteSchema = z
  .object({
    customer_id: uuidSchema.nullish(),
    customer_name: optionalText(200),
    legal_name: optionalText(200),
    name: nonEmptyText(200, 'שם האתר'),
    address: nonEmptyText(500, 'כתובת האתר'),
    service_area: optionalText(200),
    client_change_id: clientChangeIdSchema.nullish(),
  })
  .refine((value) => value.customer_id != null || value.customer_name !== null, {
    message: 'יש לבחור לקוח קיים או להזין שם לקוח חדש.',
    path: ['customer_name'],
  });

export type CreateSiteInput = z.infer<typeof createSiteSchema>;

/**
 * The columns `sites` (U) may touch. PERMISSION_MATRIX.md limits the office to
 * non-financial fields, and these three are the whole of that list
 * (`SITE_NON_FINANCIAL_COLUMNS`); status moves only through cancel/freeze.
 */
export const updateSiteSchema = z
  .object({
    name: optionalText(200),
    address: optionalText(500),
    service_area: optionalText(200),
  })
  .refine((value) => value.name !== null || value.address !== null || value.service_area !== null, {
    message: 'לא נשלח שום שדה לעדכון.',
  });

export type UpdateSiteInput = z.infer<typeof updateSiteSchema>;

export const listCustomersQuerySchema = paginationSchema.extend({
  status: z.enum(CUSTOMER_STATUSES).nullish(),
});

export type ListCustomersQuery = z.infer<typeof listCustomersQuerySchema>;

export const updateCustomerSchema = z
  .object({
    name: optionalText(200),
    legal_name: optionalText(200).optional(),
    notes: optionalText(2000).optional(),
  })
  .refine(
    (value) => value.name !== null || value.legal_name !== undefined || value.notes !== undefined,
    { message: 'לא נשלח שום שדה לעדכון.' },
  );

export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;
