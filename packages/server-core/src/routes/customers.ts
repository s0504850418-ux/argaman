import { businessDate } from '@argaman/business-rules';
import { asBranded } from '@argaman/shared-types';
import type { RequestContext, SiteId } from '@argaman/shared-types';
import { listCustomersQuerySchema, updateCustomerSchema } from '@argaman/shared-validation';
import type { ListCustomersQuery, UpdateCustomerInput } from '@argaman/shared-validation';

import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { assertAuthorized } from '../authorization.ts';
import type { SqlExecutor } from '../database.ts';
import { notFound } from '../errors.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import { decodeCursor, encodeCursor } from '../pagination.ts';
import type { RouteDefinition } from '../router.ts';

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
 */

interface CustomerRow {
  id: string;
  name: string;
  legal_name: string | null;
  status: string;
  notes: string | null;
  created_at: Date;
  site_count: string;
  sort_name: string;
}

const CUSTOMER_COLUMNS = `c.id, c.name, c.legal_name, c.status::text as status, c.notes, c.created_at,
        (select count(*) from public.sites s where s.customer_id = c.id and s.deleted_at is null)::text
          as site_count,
        lower(c.name) as sort_name`;

function serialiseCustomer(row: CustomerRow) {
  return {
    id: row.id,
    name: row.name,
    legal_name: row.legal_name,
    status: row.status,
    notes: row.notes,
    site_count: Number(row.site_count),
    created_at: row.created_at.toISOString(),
  };
}

/** The one customer a customer user may see, or null for staff (who see all). */
function customerScope(context: RequestContext): string | null {
  return context.actor.kind === 'customer_user' ? context.tenant.customerId : null;
}

function assertStaffWide(context: RequestContext, action: 'read' | 'update'): void {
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
        data: { items: rows.map(serialiseCustomer) },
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
      open_tickets: string;
      next_visit_date: string | null;
    }>(
      `select s.id, s.name, s.address, s.service_area, s.status::text as status,
              (select count(*) from public.tickets t
                where t.site_id = s.id and t.deleted_at is null
                  and t.status in ('open', 'assigned_to_visit', 'in_progress'))::text as open_tickets,
              (select min(v.scheduled_date)::text from public.visits v
                where v.site_id = s.id and v.deleted_at is null and v.status = 'scheduled'
                  -- Today in Jerusalem, from the server's clock: the database's
                  -- current_date is UTC, which between 00:00 and 03:00 Israel
                  -- time is still yesterday and offered yesterday's visit.
                  and v.scheduled_date >= $4::date) as next_visit_date
         from public.sites s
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
          ...serialiseCustomer(customer),
          sites: sites.map((site) => ({
            id: site.id,
            customer_id: customer.id,
            customer_name: customer.name,
            name: site.name,
            address: site.address,
            service_area: site.service_area,
            status: site.status,
            open_tickets: Number(site.open_tickets),
            next_visit_date: site.next_visit_date,
          })),
        },
        meta,
      ),
    };
  },
};

export const updateCustomerRoute: RouteDefinition<UpdateCustomerInput, never> = {
  method: 'PATCH',
  pattern: '/customers/:id',
  bodySchema: updateCustomerSchema,
  handle: async ({ context, database, body, params, meta }) => {
    assertStaffWide(context, 'update');
    const before = await loadCustomer(database, params['id']!, null);

    const updated = await database.transaction(async (tx) => {
      await tx.query(
        `update public.customers
            set name = coalesce($2, name),
                legal_name = case when $3::boolean then $4 else legal_name end,
                notes = case when $5::boolean then $6 else notes end
          where id = $1`,
        [
          before.id,
          body.name,
          body.legal_name !== undefined,
          body.legal_name ?? null,
          body.notes !== undefined,
          body.notes ?? null,
        ],
      );

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.CUSTOMER_UPDATED,
        entityType: 'customers',
        entityId: before.id,
        previousValue: { name: before.name, legal_name: before.legal_name, notes: before.notes },
        newValue: body,
      });

      return loadCustomer(tx, before.id, null);
    });

    return { status: 200, body: success(serialiseCustomer(updated), meta) };
  },
};

export const customerRoutes = [listCustomersRoute, getCustomerRoute, updateCustomerRoute];

/** Exported for the site routes, which answer with the customer's name. */
export function siteIdOf(id: string): SiteId {
  return asBranded<SiteId>(id);
}
