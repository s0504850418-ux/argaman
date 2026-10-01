import { businessDate } from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type { RequestContext, SiteId } from '@argaman/shared-types';
import { listCustomersQuerySchema, updateCustomerSchema } from '@argaman/shared-validation';
import type { ListCustomersQuery, UpdateCustomerInput } from '@argaman/shared-validation';

import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { assertAuthorized } from '../authorization.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError, notFound } from '../errors.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import { decodeCursor, encodeCursor } from '../pagination.ts';
import type { RouteDefinition } from '../router.ts';
import { cancelFutureSiteVisits, regenerateSiteWindow } from '../scheduling-service.ts';

/**
 * Customers — the umbrella above sites.
 *
 * Everything operational hangs off a site (`docs/ERD.md`), which is why the
 * API had no customer endpoint until the owner asked, on 2026-09-23, for a
 * customer card that groups a customer's sites. That is all this is: the
 * customer row, its sites, and the counts a card opens with. Nothing here
 * carries money or work — those stay on the site endpoints, behind the same
 * permission rows they always had.
 *
 * Authorization rides on the `sites` rows of the matrix. Reading a customer is
 * reading its sites; editing the customer's name is `sites` (U), the row that
 * already lets management and the office correct an address. No new
 * permission is introduced and none is widened: a customer user reaches only
 * their own customer, a technician none.
 *
 * Archiving a customer (owner instruction, round 2a item 4, 2026-09-29:
 * "ארכוב לקוח") is `sites` (D), management alone: the customer and its sites
 * move to `cancelled` and their future scheduled visits are cancelled with
 * the reason. Nothing is deleted — charges, payments, tickets and history
 * stay — and restoring brings the customer, its sites and its rolling
 * schedule back.
 */

interface CustomerRow {
  id: string;
  name: string;
  legal_name: string | null;
  owner_contact_name: string | null;
  owner_contact_phone: string | null;
  status: string;
  notes: string | null;
  created_at: Date;
  archived_at: Date | null;
  archived_reason: string | null;
  archived_by_name: string | null;
  site_count: string;
  sort_name: string;
}

const CUSTOMER_COLUMNS = `c.id, c.name, c.legal_name, c.owner_contact_name, c.owner_contact_phone,
        c.status::text as status, c.notes, c.created_at,
        c.archived_at, c.archived_reason,
        (select e.full_name from public.employees e where e.id = c.archived_by_employee_id)
          as archived_by_name,
        (select count(*) from public.sites s where s.customer_id = c.id and s.deleted_at is null)::text
          as site_count,
        lower(c.name) as sort_name`;

/**
 * The wire shape of one customer.
 *
 * Whether and since when the customer is archived is plain to everyone who
 * may read it; why, and who did it, are the office's (round 2a item 4) — a
 * customer sees that a visit was cancelled, not the office's reason for it,
 * and the same holds here.
 */
function serialiseCustomer(row: CustomerRow, context: RequestContext) {
  const staff = context.actor.kind === 'employee';
  return {
    id: row.id,
    name: row.name,
    legal_name: row.legal_name,
    owner_contact_name: row.owner_contact_name,
    owner_contact_phone: row.owner_contact_phone,
    status: row.status,
    notes: row.notes,
    site_count: Number(row.site_count),
    created_at: row.created_at.toISOString(),
    archived_at: row.archived_at?.toISOString() ?? null,
    archived_reason: staff ? row.archived_reason : null,
    archived_by_name: staff ? row.archived_by_name : null,
  };
}

/** The one customer a customer user may see, or null for staff (who see all). */
function customerScope(context: RequestContext): string | null {
  return context.actor.kind === 'customer_user' ? context.tenant.customerId : null;
}

function assertStaffWide(context: RequestContext, action: 'read' | 'update' | 'delete'): void {
  assertAuthorized({
    actor: context.actor,
    tenant: context.tenant,
    resource: 'sites',
    action,
    // A customer is not a site somebody was sent to: own-scope roles
    // (a technician) are refused here rather than shown a narrower list.
    ownership: { isOwnRecord: false },
  });
}

async function loadCustomer(
  sql: SqlExecutor,
  customerId: string,
  scope: string | null,
): Promise<CustomerRow> {
  const rows = await sql.query<CustomerRow>(
    `select ${CUSTOMER_COLUMNS}
       from public.customers c
      where c.id = $1 and c.deleted_at is null
        and ($2::uuid is null or c.id = $2::uuid)`,
    [customerId, scope],
  );
  const row = rows[0];
  if (row === undefined) throw notFound('הלקוח לא נמצא.');
  return row;
}

export const listCustomersRoute: RouteDefinition<never, ListCustomersQuery> = {
  method: 'GET',
  pattern: '/customers',
  querySchema: listCustomersQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertStaffWide(context, 'read');

    const cursor = decodeCursor(query.cursor, 2);
    const rows = await database.query<CustomerRow>(
      `select ${CUSTOMER_COLUMNS}
         from public.customers c
        where c.deleted_at is null${demoFilter(context, 'c')}
          and ($1::uuid is null or c.id = $1::uuid)
          and ($2::text is null or c.status::text = $2::text)
          and ($3::text is null or (lower(c.name), c.id::text) > ($3::text, $4::text))
        order by lower(c.name), c.id
        limit $5`,
      [
        customerScope(context),
        query.status ?? null,
        cursor?.[0] ?? null,
        cursor?.[1] ?? null,
        query.limit,
      ],
    );

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? encodeCursor(last.sort_name, last.id)
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map((row) => serialiseCustomer(row, context)) },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

export const getCustomerRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/customers/:id',
  handle: async ({ context, database, params, meta }) => {
    assertStaffWide(context, 'read');
    const customer = await loadCustomer(database, params['id']!, customerScope(context));

    const sites = await database.query<{
      id: string;
      name: string;
      address: string;
      service_area: string | null;
      status: string;
      contact_name: string | null;
      contact_phone: string | null;
      default_technician_id: string | null;
      default_technician_name: string | null;
      default_technician_active: boolean | null;
      open_tickets: string;
      next_visit_date: string | null;
      has_open_sos: boolean;
    }>(
      `select s.id, s.name, s.address, s.service_area, s.status::text as status,
              s.contact_name, s.contact_phone, s.default_technician_id,
              dt.full_name as default_technician_name,
              (dt.status = 'active' and dt.deleted_at is null) as default_technician_active,
              (select count(*) from public.tickets t
                where t.site_id = s.id and t.deleted_at is null
                  and t.status in ('open', 'assigned_to_visit', 'in_progress'))::text as open_tickets,
              exists (select 1 from public.sos_requests q
                       where q.site_id = s.id and q.deleted_at is null
                         and q.status in ('open', 'claimed', 'en_route', 'escalated')) as has_open_sos,
              (select min(v.scheduled_date)::text from public.visits v
                where v.site_id = s.id and v.deleted_at is null and v.status = 'scheduled'
                  -- Today in Jerusalem, from the server's clock: the database's
                  -- current_date is UTC, which between 00:00 and 03:00 Israel
                  -- time is still yesterday and offered yesterday's visit.
                  and v.scheduled_date >= $4::date) as next_visit_date
         from public.sites s
         left join public.employees dt on dt.id = s.default_technician_id
        where s.customer_id = $1 and s.deleted_at is null
          -- A customer user sees only the sites their access list allows.
          and ($2::boolean or s.id = any($3::uuid[]))
        order by lower(s.name), s.id`,
      [
        customer.id,
        context.tenant.allSites,
        context.tenant.allSites ? [] : context.tenant.siteIds,
        businessDate(context.now),
      ],
    );

    return {
      status: 200,
      body: success(
        {
          ...serialiseCustomer(customer, context),
          sites: sites.map((site) => ({
            id: site.id,
            customer_id: customer.id,
            customer_name: customer.name,
            name: site.name,
            address: site.address,
            service_area: site.service_area,
            status: site.status,
            // The branch's contact, and for staff its regular technician —
            // what every other site read carries since round 2a.
            // The red dot (finding 8): an open emergency at this branch.
            has_open_sos: site.has_open_sos,
            contact_name: site.contact_name,
            contact_phone: site.contact_phone,
            ...(context.actor.kind === 'employee'
              ? {
                  default_technician_id: site.default_technician_id,
                  default_technician_name: site.default_technician_name,
                  default_technician_active: site.default_technician_active ?? false,
                }
              : {}),
            open_tickets: Number(site.open_tickets),
            next_visit_date: site.next_visit_date,
          })),
        },
        meta,
      ),
    };
  },
};

/** What an archive or a restore did, for the screen's confirmation line. */
type ArchiveOutcome =
  | { sites_cancelled: number; visits_cancelled: number }
  | { sites_restored: number; visits_created: number };

/**
 * "ארכוב לקוח": the customer and every site of theirs to `cancelled`, and
 * their scheduled visits from today on cancelled with the reason — the same
 * cancellation the office makes one visit at a time. Charges, payments,
 * credits, tickets and every past visit stay exactly as they are; a
 * cancelled site is neither rolled forward nor billed for a new month.
 */
async function archiveCustomer(
  tx: SqlExecutor,
  context: RequestContext,
  customer: CustomerRow,
  reason: string,
): Promise<ArchiveOutcome> {
  // `sites` (D) is management's alone, so the actor is an employee.
  const archivedBy = context.actor.kind === 'employee' ? context.actor.employeeId : null;
  await tx.query(
    `update public.customers
        set status = 'cancelled', archived_at = now(), archived_reason = $2,
            archived_by_employee_id = $3
      where id = $1`,
    [customer.id, reason, archivedBy],
  );

  const sites = await tx.query<{ id: string; status: string }>(
    `select id, status::text as status from public.sites
      where customer_id = $1 and deleted_at is null
      order by id`,
    [customer.id],
  );
  await tx.query(
    `update public.sites set status = 'cancelled'
      where customer_id = $1 and deleted_at is null and status <> 'cancelled'`,
    [customer.id],
  );

  const today = businessDate(context.now);
  let visitsCancelled = 0;
  for (const site of sites) {
    visitsCancelled += await cancelFutureSiteVisits(tx, context, {
      siteId: site.id,
      fromDate: today,
      reason: `הלקוח הועבר לארכיון: ${reason}`,
    });
  }

  const sitesCancelled = sites.filter((site) => site.status !== 'cancelled').length;
  await writeAuditEntry(tx, context, {
    action: AUDIT_ACTIONS.CUSTOMER_ARCHIVED,
    entityType: 'customers',
    entityId: customer.id,
    previousValue: {
      status: customer.status,
      sites: sites.map((site) => ({ id: site.id, status: site.status })),
    },
    newValue: {
      status: 'cancelled',
      reason,
      sites_cancelled: sitesCancelled,
      visits_cancelled: visitsCancelled,
    },
  });

  return { sites_cancelled: sitesCancelled, visits_cancelled: visitsCancelled };
}

/**
 * "החזרה מהארכיון": the customer and its cancelled sites back to `active`,
 * and each site's rolling window generated again in the same transaction, so
 * the schedule is back the moment the customer is. The visits the archive
 * cancelled stay cancelled — a cancellation is history — and new ones take
 * their dates; the regular technician takes them, as the daily roll would.
 */
async function restoreCustomer(
  tx: SqlExecutor,
  context: RequestContext,
  customer: CustomerRow,
): Promise<ArchiveOutcome> {
  await tx.query(
    `update public.customers
        set status = 'active', archived_at = null, archived_reason = null,
            archived_by_employee_id = null
      where id = $1`,
    [customer.id],
  );
  const restored = await tx.query<{ id: string }>(
    `update public.sites set status = 'active'
      where customer_id = $1 and deleted_at is null and status = 'cancelled'
      returning id`,
    [customer.id],
  );

  let visitsCreated = 0;
  // In id order, so two schedule locks are always taken in the same order.
  for (const site of [...restored].sort((a, b) => a.id.localeCompare(b.id))) {
    visitsCreated += await regenerateSiteWindow(tx, { siteId: site.id, now: context.now });
  }

  await writeAuditEntry(tx, context, {
    action: AUDIT_ACTIONS.CUSTOMER_RESTORED,
    entityType: 'customers',
    entityId: customer.id,
    previousValue: {
      status: customer.status,
      archived_at: customer.archived_at?.toISOString() ?? null,
      archived_reason: customer.archived_reason,
    },
    newValue: {
      status: 'active',
      sites_restored: restored.length,
      visits_created: visitsCreated,
    },
  });

  return { sites_restored: restored.length, visits_created: visitsCreated };
}

export const updateCustomerRoute: RouteDefinition<UpdateCustomerInput, never> = {
  method: 'PATCH',
  pattern: '/customers/:id',
  bodySchema: updateCustomerSchema,
  handle: async ({ context, database, body, params, meta }) => {
    const archiving = body.archived !== undefined;
    const details =
      body.name !== null ||
      body.legal_name !== undefined ||
      body.owner_contact_name !== undefined ||
      body.owner_contact_phone !== undefined ||
      body.notes !== undefined;
    // The details are `sites` (U), as they always were. The archive, either
    // way, is `sites` (D), which the matrix gives to management alone — the
    // office is refused it however the request is shaped.
    if (details || !archiving) assertStaffWide(context, 'update');
    if (archiving) assertStaffWide(context, 'delete');

    const before = await loadCustomer(database, params['id']!, null);
    if (body.archived === true && before.archived_at !== null) {
      throw new ApiError(API_ERROR_CODES.CONFLICT, 'הלקוח כבר בארכיון.', { field: 'archived' });
    }
    if (body.archived === false && before.archived_at === null) {
      throw new ApiError(API_ERROR_CODES.CONFLICT, 'הלקוח אינו בארכיון.', { field: 'archived' });
    }

    const outcome = await database.transaction(async (tx) => {
      if (details) {
        await tx.query(
          `update public.customers
              set name = coalesce($2, name),
                  legal_name = case when $3::boolean then $4 else legal_name end,
                  owner_contact_name = case when $5::boolean then $6 else owner_contact_name end,
                  owner_contact_phone = case when $7::boolean then $8 else owner_contact_phone end,
                  notes = case when $9::boolean then $10 else notes end
            where id = $1`,
          [
            before.id,
            body.name,
            body.legal_name !== undefined,
            body.legal_name ?? null,
            body.owner_contact_name !== undefined,
            body.owner_contact_name ?? null,
            body.owner_contact_phone !== undefined,
            body.owner_contact_phone ?? null,
            body.notes !== undefined,
            body.notes ?? null,
          ],
        );

        await writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.CUSTOMER_UPDATED,
          entityType: 'customers',
          entityId: before.id,
          previousValue: {
            name: before.name,
            legal_name: before.legal_name,
            owner_contact_name: before.owner_contact_name,
            owner_contact_phone: before.owner_contact_phone,
            notes: before.notes,
          },
          newValue: {
            name: body.name,
            legal_name: body.legal_name,
            owner_contact_name: body.owner_contact_name,
            owner_contact_phone: body.owner_contact_phone,
            notes: body.notes,
          },
        });
      }

      const archive =
        body.archived === true
          ? await archiveCustomer(tx, context, before, body.archive_reason!)
          : body.archived === false
            ? await restoreCustomer(tx, context, before)
            : null;

      return { customer: await loadCustomer(tx, before.id, null), archive };
    });

    return {
      status: 200,
      body: success(
        { ...serialiseCustomer(outcome.customer, context), ...(outcome.archive ?? {}) },
        meta,
      ),
    };
  },
};

export const customerRoutes = [listCustomersRoute, getCustomerRoute, updateCustomerRoute];

/** Exported for the site routes, which answer with the customer's name. */
export function siteIdOf(id: string): SiteId {
  return asBranded<SiteId>(id);
}
