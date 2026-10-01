import { z } from 'zod';

import { CUSTOMER_STATUSES, SITE_STATUSES } from '@argaman/shared-types';

import { maintenanceRowsSchema } from './maintenance-plans.ts';
import { initialPlanSchema } from './plans.ts';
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
  /**
   * Staff filter (round 2c, the routes screen): sites whose plan in force
   * today was made from this template — or, with the literal `custom`, sites
   * whose plan in force names no template at all. When present, each row also
   * carries `plan_matches_template`.
   */
  plan_template_id: uuidSchema.or(z.literal('custom')).nullish(),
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
    /**
     * The business owner - the person deals are closed with (fix run
     * 2026-10-01, finding 1). Stored on the customer; meaningful when a new
     * customer is described and ignored when an existing one is reused.
     */
    owner_contact_name: optionalText(200),
    owner_contact_phone: optionalText(40),
    /**
     * Optional since the fix run of 2026-10-01 (finding 1): a business's
     * first branch is simply the business, so an empty name derives from the
     * customer's. A branch added to a customer that already has one still
     * needs its own name - the server refuses it without.
     */
    name: optionalText(200),
    address: nonEmptyText(500, 'כתובת'),
    service_area: optionalText(200),
    /** The contact person at the branch and their telephone (round 2a). */
    contact_name: optionalText(200),
    contact_phone: optionalText(40),
    /** "טכנאי קבוע": an active technician or senior technician, or nobody. */
    default_technician_id: uuidSchema.nullish(),
    /**
     * The site's first plan, created in the same transaction (round 2a item
     * 9). Omitted, the site is created with no plan, exactly as before — an
     * older client may still send none, though since round 2b no screen
     * does, and lead conversion (`POST /leads/:id/convert`) requires one.
     */
    plan: initialPlanSchema.nullish(),
    /**
     * The wizard's optional preventive-maintenance rows (round 2d part 2,
     * decision 4): filled, they are created in the same transaction; absent
     * or empty, nothing changes.
     */
    maintenance_rows: maintenanceRowsSchema,
    client_change_id: clientChangeIdSchema.nullish(),
  })
  .refine((value) => value.customer_id != null || value.customer_name !== null, {
    message: 'יש לבחור לקוח קיים או להזין שם לקוח חדש.',
    path: ['customer_name'],
  });

export type CreateSiteInput = z.infer<typeof createSiteSchema>;

/**
 * The columns `sites` (U) may touch. PERMISSION_MATRIX.md limits the office to
 * non-financial fields, and these are the whole of that list
 * (`SITE_NON_FINANCIAL_COLUMNS`); status moves only through the customer's
 * archive and freeze.
 *
 * The first three keep their original meaning — absent or empty is
 * "unchanged". The round 2a fields can be cleared, so for them absent is
 * "unchanged" and an explicit null (or an empty string) is "none".
 */
export const updateSiteSchema = z
  .object({
    name: optionalText(200),
    address: optionalText(500),
    service_area: optionalText(200),
    contact_name: optionalText(200).optional(),
    contact_phone: optionalText(40).optional(),
    default_technician_id: uuidSchema.nullable().optional(),
  })
  .refine(
    (value) =>
      value.name !== null ||
      value.address !== null ||
      value.service_area !== null ||
      value.contact_name !== undefined ||
      value.contact_phone !== undefined ||
      value.default_technician_id !== undefined,
    { message: 'לא נשלח שום שדה לעדכון.' },
  );

export type UpdateSiteInput = z.infer<typeof updateSiteSchema>;

export const listCustomersQuerySchema = paginationSchema.extend({
  status: z.enum(CUSTOMER_STATUSES).nullish(),
});

export type ListCustomersQuery = z.infer<typeof listCustomersQuerySchema>;

export const updateCustomerSchema = z
  .object({
    name: optionalText(200),
    legal_name: optionalText(200).optional(),
    /** The business owner's name and phone (fix run 2026-10-01, finding 1). */
    owner_contact_name: optionalText(200).optional(),
    owner_contact_phone: optionalText(40).optional(),
    notes: optionalText(2000).optional(),
    /**
     * Archive (true) or restore (false) the customer — round 2a item 4.
     * `sites` (D), management only. Archiving takes a reason; it moves the
     * customer and its sites to `cancelled` and cancels their future
     * scheduled visits. Nothing is deleted.
     */
    archived: z.boolean().optional(),
    archive_reason: optionalText(1000).optional(),
  })
  .refine(
    (value) =>
      value.name !== null ||
      value.legal_name !== undefined ||
      value.owner_contact_name !== undefined ||
      value.owner_contact_phone !== undefined ||
      value.notes !== undefined ||
      value.archived !== undefined,
    { message: 'לא נשלח שום שדה לעדכון.' },
  )
  .refine((value) => value.archived !== true || (value.archive_reason ?? null) !== null, {
    message: 'יש לכתוב את סיבת ההעברה לארכיון.',
    path: ['archive_reason'],
  });

export type UpdateCustomerInput = z.infer<typeof updateCustomerSchema>;
