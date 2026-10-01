import { businessDate } from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type { RequestContext, SiteId } from '@argaman/shared-types';
import {
  createSiteSchema,
  listSitesQuerySchema,
  updateSiteSchema,
} from '@argaman/shared-validation';
import type { CreateSiteInput, ListSitesQuery, UpdateSiteInput } from '@argaman/shared-validation';

import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { assertAuthorized, checkAuthorization } from '../authorization.ts';
import { assertAssignableTechnician, setUpSiteWithCustomer } from '../customer-service.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import { decodeCursor, encodeCursor } from '../pagination.ts';
import { isTechnicianAtSite, loadSite } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';
import { replaceRegularTechnician } from '../scheduling-service.ts';
import { canonicalServiceArea, listServiceAreas } from '../service-areas.ts';
import { inEffectOnSql } from '../versions-sql.ts';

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
 *
 * Round 2a (2026-09-29) added three fields, all non-financial: the branch's
 * contact person and telephone (items 4 and 7) and its regular technician
 * (item 9), whose name only staff receive.
 */

interface SiteListRow {
  id: string;
  customer_id: string;
  customer_name: string;
  name: string;
  address: string;
  service_area: string | null;
  status: string;
  contact_name: string | null;
  contact_phone: string | null;
  owner_contact_name: string | null;
  owner_contact_phone: string | null;
  /** An open emergency at the site (finding 8, 2026-10-01): the red dot. */
  has_open_sos: boolean;
  default_technician_id: string | null;
  default_technician_name: string | null;
  default_technician_active: boolean | null;
  sort_name: string;
  /** Selected by the list query only, and only meaningful with its filter. */
  plan_matches_template?: boolean | null;
}

const SITE_COLUMNS = `s.id, s.customer_id, c.name as customer_name, s.name, s.address,
        s.service_area, s.status::text as status, s.contact_name, s.contact_phone,
        c.owner_contact_name, c.owner_contact_phone,
        exists (select 1 from public.sos_requests q
                 where q.site_id = s.id and q.deleted_at is null
                   and q.status in ('open', 'claimed', 'en_route', 'escalated')) as has_open_sos,
        s.default_technician_id, dt.full_name as default_technician_name,
        (dt.status = 'active' and dt.deleted_at is null) as default_technician_active,
        lower(s.name) as sort_name`;

const SITE_FROM = `public.sites s
         join public.customers c on c.id = s.customer_id
         left join public.employees dt on dt.id = s.default_technician_id`;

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

    /*
     * The plan-template filter (round 2c, the routes screen) is a staff
     * filter: which plan a site is on is `site_plans` territory, and the one
     * customer role holding that row reads its own plan through the plan
     * endpoint, not by comparing sites. "In force" is the one rule
     * (`inEffectOnSql`, today's business date). `custom` means the plan in
     * force names no template.
     */
    const templateFilter = query.plan_template_id ?? null;
    if (templateFilter !== null && context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }
    const wantsCustom = templateFilter === 'custom';
    const templateId = wantsCustom ? null : templateFilter;
    const today = businessDate(context.now);

    const cursor = decodeCursor(query.cursor, 2);

    const rows = await database.query<SiteListRow>(
      `select ${SITE_COLUMNS},
              -- Display-only, asked for only with the filter: whether the
              -- in-force plan's terms still equal the template's current
              -- terms. Null for 'custom' (there is nothing to compare with).
              case
                when not $9::boolean or $10::boolean then null
                else (select (p.visits_per_month = t.visits_per_month
                          and p.hours_per_visit = t.hours_per_visit
                          and p.monthly_price = t.monthly_price
                          and p.sos_hourly_rate is not distinct from t.sos_hourly_rate)
                        from public.site_plans p
                        join public.plan_templates t on t.id = $11::uuid
                       where p.site_id = s.id and ${inEffectOnSql('p', '$12::date')}
                       limit 1)
              end as plan_matches_template
         from ${SITE_FROM}
        where s.deleted_at is null${demoFilter(context, 's')}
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
          -- The plan-template filter: the plan in force today links to the
          -- named template, or ('custom') links to none.
          and (
            not $9::boolean
            or exists (
              select 1
                from public.site_plans p
               where p.site_id = s.id
                 and ${inEffectOnSql('p', '$12::date')}
                 and (($10::boolean and p.based_on_template_id is null)
                   or (not $10::boolean and p.based_on_template_id = $11::uuid))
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
        templateFilter !== null,
        wantsCustom,
        templateId,
        today,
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
        data: {
          items: rows.map((row) => ({
            ...serialiseSite(row, context),
            // Only when the filter asked the question; null for 'custom'.
            ...(templateFilter === null
              ? {}
              : { plan_matches_template: row.plan_matches_template ?? null }),
          })),
        },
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

    return {
      status: 200,
      body: success(serialiseSite(await readSite(database, siteId), context), meta),
    };
  },
};

/**
 * The wire shape of one site.
 *
 * The regular technician is internal: the office and the field see who it is;
 * a customer user sees the branch's own contact details and nothing about
 * who Argaman sends.
 */
function serialiseSite(site: SiteListRow, context: RequestContext) {
  return {
    id: site.id,
    customer_id: site.customer_id,
    customer_name: site.customer_name,
    name: site.name,
    address: site.address,
    service_area: site.service_area,
    status: site.status,
    contact_name: site.contact_name,
    contact_phone: site.contact_phone,
    // The business owner (finding 1, 2026-10-01): the fallback contact when
    // the branch has none of its own. Same readers as the rest of the row.
    owner_contact_name: site.owner_contact_name,
    owner_contact_phone: site.owner_contact_phone,
    // The red dot (finding 8): an open emergency at this site, for every
    // reader the row already had — it vanishes when the call closes.
    has_open_sos: site.has_open_sos,
    ...(context.actor.kind === 'employee'
      ? {
          default_technician_id: site.default_technician_id,
          default_technician_name: site.default_technician_name,
          default_technician_active: site.default_technician_active ?? false,
        }
      : {}),
  };
}

async function readSite(sql: SqlExecutor, siteId: string): Promise<SiteListRow> {
  const rows = await sql.query<SiteListRow>(
    `select ${SITE_COLUMNS}
       from ${SITE_FROM}
      where s.id = $1 and s.deleted_at is null`,
    [siteId],
  );
  return rows[0]!;
}

/**
 * A customer and a site, without a lead.
 *
 * `sites` (C) in PERMISSION_MATRIX.md — management and the office. The same
 * set-up conversion performs, through the same function
 * (`setUpSiteWithCustomer`, customer-service.ts), so the two doors cannot
 * produce two kinds of customer. Idempotent: a retried request answers
 * with what the first one made.
 *
 * Round 2a (item 9, the set-up wizard): the request may carry the branch's
 * contact, its regular technician and its first plan, and all of it is made
 * in the one transaction — a customer never exists half set up. The plan is
 * `site_plans` (C), which the same two roles hold; its pattern generates the
 * visits at once, and the regular technician takes them.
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
    if (body.plan != null) {
      assertAuthorized({
        actor: context.actor,
        tenant: context.tenant,
        resource: 'site_plans',
        action: 'create',
      });
    }
    if ((body.maintenance_rows ?? []).length > 0) {
      assertAuthorized({
        actor: context.actor,
        tenant: context.tenant,
        resource: 'site_maintenance_plans',
        action: 'create',
      });
    }

    const outcome = await database.transaction(async (tx) =>
      setUpSiteWithCustomer(tx, context, {
        customerId: body.customer_id ?? null,
        customerName: body.customer_name,
        legalName: body.legal_name,
        ownerContactName: body.owner_contact_name,
        ownerContactPhone: body.owner_contact_phone,
        siteName: body.name,
        address: body.address,
        serviceArea: body.service_area,
        contactName: body.contact_name,
        contactPhone: body.contact_phone,
        defaultTechnicianId: body.default_technician_id ?? null,
        plan: body.plan ?? null,
        maintenanceRows: body.maintenance_rows ?? null,
        origin: {},
      }),
    );

    const site = await readSite(database, outcome.siteId);

    return {
      status: 201,
      body: success(
        {
          ...serialiseSite(site, context),
          created_customer: outcome.createdCustomer,
          ...(outcome.plan === null
            ? {}
            : { plan: outcome.plan.plan, visits_created: outcome.plan.visitsCreated }),
        },
        meta,
      ),
    };
  },
};

/**
 * The non-financial fields of a site: name, address, service area, and since
 * round 2a its contact person, their telephone and its regular technician.
 *
 * `sites` (U). The office is limited to non-financial fields and these are
 * that list (`SITE_NON_FINANCIAL_COLUMNS`); management edits the same fields
 * here and moves status through the customer's archive and the freeze, not
 * this one.
 *
 * Changing the regular technician moves the future visits that were theirs
 * because of the setting to the new one (`replaceRegularTechnician`); a visit
 * the office assigned by hand stays with whoever it was given to.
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
    // One spelling per area (service-areas.ts). Null still means "unchanged".
    const serviceArea = await canonicalServiceArea(database, body.service_area);
    const technicianChanges =
      body.default_technician_id !== undefined &&
      body.default_technician_id !== before.default_technician_id;
    if (technicianChanges && body.default_technician_id !== null) {
      await assertAssignableTechnician(database, body.default_technician_id!);
    }

    const updated = await database.transaction(async (tx) => {
      await tx.query(
        `update public.sites
            set name = coalesce($2, name),
                address = coalesce($3, address),
                service_area = coalesce($4, service_area),
                contact_name = case when $5::boolean then $6 else contact_name end,
                contact_phone = case when $7::boolean then $8 else contact_phone end,
                default_technician_id = case when $9::boolean then $10::uuid
                                             else default_technician_id end
          where id = $1`,
        [
          siteId,
          body.name,
          body.address,
          serviceArea,
          body.contact_name !== undefined,
          body.contact_name ?? null,
          body.contact_phone !== undefined,
          body.contact_phone ?? null,
          technicianChanges,
          body.default_technician_id ?? null,
        ],
      );

      const reassignment = technicianChanges
        ? await replaceRegularTechnician(tx, context, {
            siteId,
            previousTechnicianId: before.default_technician_id,
            fromDate: businessDate(context.now),
          })
        : null;

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.SITE_UPDATED,
        entityType: 'sites',
        entityId: siteId,
        siteId: asBranded<SiteId>(siteId),
        previousValue: {
          name: before.name,
          address: before.address,
          service_area: before.service_area,
          contact_name: before.contact_name,
          contact_phone: before.contact_phone,
          default_technician_id: before.default_technician_id,
        },
        newValue: {
          ...body,
          service_area: serviceArea,
          ...(reassignment === null
            ? {}
            : {
                visits_unassigned: reassignment.withdrawn,
                visits_assigned: reassignment.assigned,
              }),
        },
      });

      return readSite(tx, siteId);
    });

    return { status: 200, body: success(serialiseSite(updated, context), meta) };
  },
};

/**
 * The service areas already in use, for the "אזור שירות" list on the site
 * and lead forms (owner instruction, part E, 2026-09-27).
 *
 * `sites` (R), read the way `GET /sites` reads: staff see the tenant's
 * areas, a customer user the areas of the sites their access list allows. A
 * technician's read is own-scope and there is no one site here to be attached
 * to, so the check refuses them; no technician screen carries an area. The
 * areas written on leads are added only for a caller who may read leads.
 *
 * One entry per area, spelled the way most records spell it, in Hebrew
 * alphabetical order. A closed vocabulary rather than a paged list: it grows
 * with the regions the business serves, not with its traffic.
 */
export const listServiceAreasRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/service-areas',
  handle: async ({ context, database, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'sites',
      action: 'read',
    });

    const includeLeads = checkAuthorization({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'leads',
      action: 'read',
    }).allowed;

    const areas = await listServiceAreas(database, {
      allSites: context.tenant.allSites,
      siteIds: context.tenant.siteIds,
      includeLeads,
    });

    return {
      status: 200,
      body: {
        success: true,
        data: { items: areas.map((name) => ({ name })) },
        meta: { ...meta, next_cursor: null },
      },
    };
  },
};

export const siteRoutes = [
  listSitesRoute,
  getSiteRoute,
  createSiteRoute,
  updateSiteRoute,
  listServiceAreasRoute,
];
