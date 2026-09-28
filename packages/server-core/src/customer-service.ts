import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type { RequestContext, SiteId } from '@argaman/shared-types';

import { AUDIT_ACTIONS, writeAuditEntry } from './audit.ts';
import type { SqlExecutor } from './database.ts';
import { ApiError } from './errors.ts';
import { canonicalServiceArea } from './service-areas.ts';

/**
 * Setting up a customer and a site.
 *
 * One function, two callers: converting a lead (`POST /leads/:id/convert`)
 * and adding a customer who never was a lead (`POST /sites`). The owner asked
 * for the second door on 2026-09-23 without inventing a second procedure, so
 * the inserts and the audit entries that conversion always wrote moved here
 * unchanged and conversion calls them. Nothing about what a customer or a site
 * is changed: `customers` remains the organisational umbrella and `sites` the
 * tenant unit (`docs/ERD.md`), and the permission row is still `sites` (C),
 * which PERMISSION_MATRIX.md gives to management and the office.
 */

export interface CreateSiteWithCustomerInput {
  /** Reuse an existing customer instead of creating one. */
  customerId: string | null;
  /** Required when no customer is reused. */
  customerName: string | null;
  legalName: string | null;
  siteName: string;
  address: string;
  serviceArea: string | null;
  /** Where the record came from, for the audit trail. */
  origin: { fromLeadId?: string | null };
}

export interface CreateSiteWithCustomerOutcome {
  customerId: string;
  siteId: string;
  createdCustomer: boolean;
}

export async function createSiteWithCustomer(
  tx: SqlExecutor,
  context: RequestContext,
  input: CreateSiteWithCustomerInput,
): Promise<CreateSiteWithCustomerOutcome> {
  let customerId = input.customerId;
  let createdCustomer = false;

  if (customerId !== null) {
    const rows = await tx.query<{ id: string; archived: boolean }>(
      `select id, archived_at is not null as archived
         from public.customers where id = $1 and deleted_at is null`,
      [customerId],
    );
    if (rows[0] === undefined) {
      throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'הלקוח שנבחר לא נמצא.', {
        field: 'customer_id',
      });
    }
    // An archived customer takes no new branch: it is restored first, so a
    // live site never hangs under a customer the lists call archived.
    if (rows[0].archived) {
      throw new ApiError(
        API_ERROR_CODES.CONFLICT,
        'הלקוח בארכיון. יש להחזיר אותו מהארכיון לפני הוספת סניף.',
        { field: 'customer_id' },
      );
    }
  } else {
    if (input.customerName === null || input.customerName === '') {
      throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'שם הלקוח הוא שדה חובה.', {
        field: 'customer_name',
      });
    }

    const rows = await tx.query<{ id: string }>(
      `insert into public.customers (name, legal_name, status)
       values ($1, $2, 'active')
       returning id`,
      [input.customerName, input.legalName],
    );
    customerId = rows[0]!.id;
    createdCustomer = true;

    await writeAuditEntry(tx, context, {
      action: AUDIT_ACTIONS.CUSTOMER_CREATED,
      entityType: 'customers',
      entityId: customerId,
      newValue: {
        name: input.customerName,
        ...(input.origin.fromLeadId ? { from_lead_id: input.origin.fromLeadId } : {}),
      },
    });
  }

  // One spelling per area: "ירושלים " is stored as the "ירושלים" already in use.
  const serviceArea = await canonicalServiceArea(tx, input.serviceArea);

  const siteRows = await tx.query<{ id: string }>(
    `insert into public.sites (customer_id, name, address, service_area, status)
     values ($1, $2, $3, $4, 'active')
     returning id`,
    [customerId, input.siteName, input.address, serviceArea],
  );
  const siteId = siteRows[0]!.id;

  await writeAuditEntry(tx, context, {
    action: AUDIT_ACTIONS.SITE_CREATED,
    entityType: 'sites',
    entityId: siteId,
    siteId: asBranded<SiteId>(siteId),
    newValue: {
      name: input.siteName,
      ...(input.origin.fromLeadId ? { from_lead_id: input.origin.fromLeadId } : {}),
    },
  });

  return { customerId, siteId, createdCustomer };
}
