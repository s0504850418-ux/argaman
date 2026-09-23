import { asBranded } from '@argaman/shared-types';
import type { RequestContext, SiteId } from '@argaman/shared-types';
import {
  createSiteSchema,
  listSitesQuerySchema,
  updateSiteSchema,
} from '@argaman/shared-validation';
import type { CreateSiteInput, ListSitesQuery, UpdateSiteInput } from '@argaman/shared-validation';

import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { assertAuthorized } from '../authorization.ts';
import { createSiteWithCustomer } from '../customer-service.ts';
import type { SqlExecutor } from '../database.ts';
import { success } from '../http.ts';
import { decodeCursor, encodeCursor } from '../pagination.ts';
import { isTechnicianAtSite, loadSite } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * Sites — one resource, two audiences.
 *
 * API_CONTRACTS.md section 4 makes this explicit: staff read every site in the
 * tenant, a customer user reads the sites their access list allows, and a
 * technician reads the sites they have been sent to. All three come out of the
 * same handler, because a second "customer sites" endpoint would be a second
 * place for the scoping rule to be got wrong.
 *
 * The narrowing is decided from the resolved actor, never from a request
 * parameter. `customer_id` here filters within what the caller may already
 * see; it never widens it.
 */

interface SiteListRow {
  id: string;
  customer_id: string;
  customer_name: string;
  name: string;
  address: string;
  service_area: string | null;
  status: string;
  sort_name: string;
}

function technicianScopeId(context: RequestContext): string | null {
  return context.actor.kind === 'employee' && context.actor.role === 'technician'
    ? context.actor.employeeId
    : null;
}

export const listSitesRoute: RouteDefinition<never, ListSitesQuery> = {
  method: 'GET',
  pattern: '/sites',
  querySchema: listSitesQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'sites',
      action: 'read',
      // A list is narrowed by the WHERE clause rather than by ownership of one
      // record, so own-scope roles pass the check and receive a smaller set.
      ownership: { isOwnRecord: true },
    });

    const cursor = decodeCursor(query.cursor, 2);

    const rows = await database.query<SiteListRow>(
      `select s.id, s.customer_id, c.name as customer_name, s.name, s.address,
              s.service_area, s.status::text as status, lower(s.name) as sort_name
         from public.sites s
         join public.customers c on c.id = s.customer_id
        where s.deleted_at is null
          and ($1::uuid is null or s.customer_id = $1::uuid)
          and ($2::text is null or s.status::text = $2::text)
          -- Tenant scope: staff see the whole tenant, a customer user sees the
          -- sites resolved for them when the request context was built.
          and ($3::boolean or s.id = any($4::uuid[]))
          -- Own-scope for a technician: sites they have been assigned to.
          and (
            $5::uuid is null
            or exists (
              select 1
                from public.visit_assignments va
                join public.visits v on v.id = va.visit_id
               where v.site_id = s.id
                 and va.employee_id = $5::uuid
                 and va.deleted_at is null
                 and v.deleted_at is null
            )
          )
          -- Keyset pagination on the sort key, so a site inserted between two
          -- pages neither hides a row nor repeats one.
          and ($6::text is null or (lower(s.name), s.id::text) > ($6::text, $7::text))
        order by lower(s.name), s.id
        limit $8`,
      [
        query.customer_id ?? null,
        query.status ?? null,
        context.tenant.allSites,
        context.tenant.allSites ? [] : context.tenant.siteIds,
        technicianScopeId(context),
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
        data: { items: rows.map(serialiseSite) },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

export const getSiteRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/sites/:id',
  handle: async ({ context, database, params, meta }) => {
    const siteId = params['id']!;
    // Loaded before the check so the check can be asked about a real site, and
    // a site outside the caller's tenant reads as not found rather than as a
    // refusal that confirms it exists.
    await loadSite(database, siteId);

    const technicianId = technicianScopeId(context);
    const isOwnRecord =
      technicianId === null || (await isTechnicianAtSite(database, siteId, technicianId));

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'sites',
      action: 'read',
      siteId: asBranded<SiteId>(siteId),
      ownership: { isOwnRecord },
    });

    const rows = await database.query<SiteListRow>(
      `select s.id, s.customer_id, c.name as customer_name, s.name, s.address,
              s.service_area, s.status::text as status, lower(s.name) as sort_name
         from public.sites s
         join public.customers c on c.id = s.customer_id
        where s.id = $1 and s.deleted_at is null`,
      [siteId],
    );

    return { status: 200, body: success(serialiseSite(rows[0]!), meta) };
  },
};

function serialiseSite(site: SiteListRow) {
  return {
    id: site.id,
    customer_id: site.customer_id,
    customer_name: site.customer_name,
    name: site.name,
    address: site.address,
    service_area: site.service_area,
    status: site.status,
  };
}

async function readSite(sql: SqlExecutor, siteId: string): Promise<SiteListRow> {
  const rows = await sql.query<SiteListRow>(
    `select s.id, s.customer_id, c.name as customer_name, s.name, s.address,
            s.service_area, s.status::text as status, lower(s.name) as sort_name
       from public.sites s
       join public.customers c on c.id = s.customer_id
      where s.id = $1 and s.deleted_at is null`,
    [siteId],
  );
  return rows[0]!;
}

/**
 * A customer and a site, without a lead.
 *
 * `sites` (C) in PERMISSION_MATRIX.md — management and the office. The same
 * set-up conversion performs, through the same function, so the two doors
 * cannot produce two kinds of customer. Idempotent: a retried request answers
 * with what the first one made.
 */
export const createSiteRoute: RouteDefinition<CreateSiteInput, never> = {
  method: 'POST',
  pattern: '/sites',
  bodySchema: createSiteSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'sites',
      action: 'create',
    });

    const outcome = await database.transaction((tx) =>
      createSiteWithCustomer(tx, context, {
        customerId: body.customer_id ?? null,
        customerName: body.customer_name,
        legalName: body.legal_name,
        siteName: body.name,
        address: body.address,
        serviceArea: body.service_area,
        origin: {},
      }),
    );

    const site = await readSite(database, outcome.siteId);

    return {
      status: 201,
      body: success({ ...serialiseSite(site), created_customer: outcome.createdCustomer }, meta),
    };
  },
};

/**
 * The non-financial fields of a site: name, address, service area.
 *
 * `sites` (U). The office is limited to non-financial fields and these are
 * that list (`SITE_NON_FINANCIAL_COLUMNS`); management edits the same three
 * here and moves status through the freeze and cancel actions, not this one.
 */
export const updateSiteRoute: RouteDefinition<UpdateSiteInput, never> = {
  method: 'PATCH',
  pattern: '/sites/:id',
  bodySchema: updateSiteSchema,
  handle: async ({ context, database, body, params, meta }) => {
    const siteId = params['id']!;
    await loadSite(database, siteId);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'sites',
      action: 'update',
      siteId: asBranded<SiteId>(siteId),
    });

    const before = await readSite(database, siteId);

    const updated = await database.transaction(async (tx) => {
      await tx.query(
        `update public.sites
            set name = coalesce($2, name),
                address = coalesce($3, address),
                service_area = coalesce($4, service_area)
          where id = $1`,
        [siteId, body.name, body.address, body.service_area],
      );

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.SITE_UPDATED,
        entityType: 'sites',
        entityId: siteId,
        siteId: asBranded<SiteId>(siteId),
        previousValue: {
          name: before.name,
          address: before.address,
          service_area: before.service_area,
        },
        newValue: body,
      });

      return readSite(tx, siteId);
    });

    return { status: 200, body: success(serialiseSite(updated), meta) };
  },
};

export const siteRoutes = [listSitesRoute, getSiteRoute, createSiteRoute, updateSiteRoute];
