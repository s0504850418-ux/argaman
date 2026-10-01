import { businessDate } from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type { RequestContext, SiteId } from '@argaman/shared-types';
import type { InitialPlanInput, MaintenancePlanRowInput } from '@argaman/shared-validation';

import { AUDIT_ACTIONS, writeAuditEntry } from './audit.ts';
import type { SqlExecutor } from './database.ts';
import { ApiError } from './errors.ts';
import { insertMaintenancePlanRows } from './routes/maintenance-plans.ts';
import { createFirstPlan } from './routes/plans.ts';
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
 *
 * Round 2b (DECISIONS.md §5 and §26, amended 2026-09-29): the whole of the
 * set-up wizard's finish lives here too — the branch contact, the regular
 * technician and the first plan with its visits (`setUpSiteWithCustomer`) —
 * so conversion and the direct door make a customer *with a plan* the same
 * way, in one transaction, with the same audit entries.
 */

export interface CreateSiteWithCustomerInput {
  /** Reuse an existing customer instead of creating one. */
  customerId: string | null;
  /** Required when no customer is reused. */
  customerName: string | null;
  legalName: string | null;
  /**
   * The business owner - the person the deal was closed with (fix run
   * 2026-10-01, finding 1). Written on the customer when a new one is
   * created; ignored when an existing customer is reused (their owner is
   * already on record, edited on the customer card).
   */
  ownerContactName: string | null;
  ownerContactPhone: string | null;
  /**
   * Empty means "the business is its branch": the site takes the customer's
   * name. A branch added to a customer that already has one must be named
   * (fix run 2026-10-01, finding 1).
   */
  siteName: string | null;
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
      `insert into public.customers (name, legal_name, owner_contact_name, owner_contact_phone, status)
       values ($1, $2, $3, $4, 'active')
       returning id`,
      [input.customerName, input.legalName, input.ownerContactName, input.ownerContactPhone],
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

  // An empty branch name derives from the business (finding 1): the first
  // branch IS the business, so nobody types "אין" to get past a field. A
  // second branch must be named - two branches under one name would be
  // indistinguishable everywhere.
  let siteName = input.siteName?.trim() ?? '';
  if (siteName === '') {
    const existing = await tx.query<{ n: string; customer_name: string }>(
      `select count(*)::text as n,
              (select name from public.customers where id = $1) as customer_name
         from public.sites where customer_id = $1 and deleted_at is null`,
      [customerId],
    );
    if (Number(existing[0]?.n ?? '0') > 0) {
      throw new ApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        'ללקוח כבר יש סניף: סניף נוסף צריך שם משלו.',
        { field: 'name' },
      );
    }
    siteName = existing[0]?.customer_name ?? input.customerName ?? '';
  }

  const siteRows = await tx.query<{ id: string }>(
    `insert into public.sites (customer_id, name, address, service_area, status)
     values ($1, $2, $3, $4, 'active')
     returning id`,
    [customerId, siteName, input.address, serviceArea],
  );
  const siteId = siteRows[0]!.id;

  await writeAuditEntry(tx, context, {
    action: AUDIT_ACTIONS.SITE_CREATED,
    entityType: 'sites',
    entityId: siteId,
    siteId: asBranded<SiteId>(siteId),
    newValue: {
      name: siteName,
      ...(input.origin.fromLeadId ? { from_lead_id: input.origin.fromLeadId } : {}),
    },
  });

  return { customerId, siteId, createdCustomer };
}

/**
 * The regular technician a request names: an active technician or senior
 * technician, the only people a visit may be given to (`POST
 * /visits/:id/assign` accepts no one else).
 */
export async function assertAssignableTechnician(
  sql: SqlExecutor,
  employeeId: string,
): Promise<void> {
  const rows = await sql.query<{ id: string }>(
    `select id from public.employees
      where id = $1 and status = 'active' and deleted_at is null
        and role in ('technician', 'senior_technician')`,
    [employeeId],
  );
  if (rows[0] === undefined) {
    throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'הטכנאי הקבוע חייב להיות טכנאי פעיל.', {
      field: 'default_technician_id',
    });
  }
}

export interface SetUpSiteInput extends CreateSiteWithCustomerInput {
  /** The contact person at the branch and their telephone (round 2a). */
  contactName: string | null;
  contactPhone: string | null;
  /** "טכנאי קבוע": an active technician or senior technician, or nobody. */
  defaultTechnicianId: string | null;
  /**
   * The site's first plan, whose pattern generates the visits at once.
   * Required at every screen since round 2b; still optional here because an
   * older client of `POST /sites` may send none.
   */
  plan: InitialPlanInput | null;
  /**
   * The wizard's optional preventive-maintenance rows (round 2d part 2,
   * decision 4): filled, they ride this same transaction; empty, nothing
   * changes. A row without its own anchor is anchored to the plan's start.
   */
  maintenanceRows: readonly MaintenancePlanRowInput[] | null;
}

export interface SetUpSiteOutcome extends CreateSiteWithCustomerOutcome {
  plan: Awaited<ReturnType<typeof createFirstPlan>> | null;
}

/**
 * The set-up wizard's finish, whole: the customer (or a branch of an
 * existing one), the site with its contact, the regular technician, and the
 * first plan with its visits — all inside the caller's transaction, so a
 * customer never exists half set up. Conversion (`POST /leads/:id/convert`)
 * and the direct door (`POST /sites`) both come through here (DECISIONS.md
 * §26 as amended 2026-09-29).
 */
export async function setUpSiteWithCustomer(
  tx: SqlExecutor,
  context: RequestContext,
  input: SetUpSiteInput,
): Promise<SetUpSiteOutcome> {
  const created = await createSiteWithCustomer(tx, context, input);

  if (input.defaultTechnicianId !== null) {
    await assertAssignableTechnician(tx, input.defaultTechnicianId);
  }
  if (
    input.contactName !== null ||
    input.contactPhone !== null ||
    input.defaultTechnicianId !== null
  ) {
    await tx.query(
      `update public.sites
          set contact_name = $2, contact_phone = $3, default_technician_id = $4
        where id = $1`,
      [created.siteId, input.contactName, input.contactPhone, input.defaultTechnicianId],
    );
  }

  // After the regular technician is on the site, so the visits the plan
  // generates are theirs from the start.
  const plan =
    input.plan === null
      ? null
      : await createFirstPlan(tx, context, { siteId: created.siteId, plan: input.plan });

  // The preventive-maintenance rows, in the same transaction (round 2d part
  // 2, decision 4): the wizard's step is optional and starts empty, so an
  // empty list — or none — changes nothing.
  if (input.maintenanceRows !== null && input.maintenanceRows.length > 0) {
    await insertMaintenancePlanRows(tx, context, {
      siteId: created.siteId,
      rows: input.maintenanceRows,
      anchorDefault: input.plan?.valid_from ?? businessDate(context.now),
    });
  }

  return { ...created, plan };
}
