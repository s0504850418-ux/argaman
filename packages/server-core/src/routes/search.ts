import { searchQuerySchema } from '@argaman/shared-validation';
import type { SearchQuery } from '@argaman/shared-validation';

import { assertAuthorized, checkAuthorization } from '../authorization.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import { toIsoString } from '../pagination.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * Global search.
 *
 * `API_CONTRACTS.md` section 4 names it and says what it returns: results
 * grouped by entity type — customer, site, ticket, visit. The matrix has the
 * row already: management, the office and a senior technician; never a
 * technician, and never anybody on the customer side.
 *
 * Matching is a plain case-insensitive substring, done with `position` rather
 * than `like`, so a term containing `%` or `_` searches for those characters
 * instead of becoming a wildcard. Nothing here is a full-text index: the
 * dataset is one company's customers and their sites, and an exact substring
 * over that is both fast enough and predictable, which a stemmed match in two
 * languages would not be.
 *
 * A visit has no text of its own. What a person searching for one actually
 * knows is where it is or when it is, so a visit matches on its site or on its
 * date — and the group stays useful rather than being dropped for want of a
 * column to match.
 *
 * A fifth group was added with CRM: leads. It is the group somebody most often
 * wants when a company name returns nothing — "we spoke to them last spring"
 * is a lead, not a customer — and it is the only group here that is narrower
 * than the search row itself, because `global_search` reaches a senior
 * technician and `leads` does not.
 *
 * Every group excludes soft-deleted rows. A deleted record is not a search
 * result; it is history, and the audit log is where history is read.
 */

interface CustomerHit {
  id: string;
  name: string;
  legal_name: string | null;
  status: string;
  site_count: string;
}

interface SiteHit {
  id: string;
  name: string;
  address: string;
  status: string;
  customer_id: string;
  customer_name: string;
}

interface TicketHit {
  id: string;
  title: string;
  status: string;
  priority: string;
  site_id: string;
  site_name: string;
  created_at: Date;
}

interface LeadHit {
  id: string;
  business_name: string;
  contact_name: string | null;
  phone: string | null;
  stage: string;
  source: string;
  converted_site_id: string | null;
}

interface VisitHit {
  id: string;
  site_id: string;
  site_name: string;
  scheduled_date: string;
  scheduled_start_time: string;
  status: string;
}

export const globalSearchRoute: RouteDefinition<never, SearchQuery> = {
  method: 'GET',
  pattern: '/search',
  querySchema: searchQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'global_search',
      action: 'read',
    });

    const term = query.q;
    const limit = query.limit;

    const customers = await database.query<CustomerHit>(
      `select c.id, c.name, c.legal_name, c.status::text as status,
              (select count(*)::text from public.sites s
                where s.customer_id = c.id and s.deleted_at is null) as site_count
         from public.customers c
        where c.deleted_at is null${demoFilter(context, 'c')}
          and (position(lower($1) in lower(c.name)) > 0
            or position(lower($1) in lower(coalesce(c.legal_name, ''))) > 0)
        order by c.name
        limit $2`,
      [term, limit],
    );

    const sites = await database.query<SiteHit>(
      `select s.id, s.name, s.address, s.status::text as status,
              s.customer_id, c.name as customer_name
         from public.sites s
         join public.customers c on c.id = s.customer_id
        where s.deleted_at is null${demoFilter(context, 's')}
          -- A branch is found by its own name and address, and since round 2c
          -- (owner instruction, part ו.1, 2026-09-30) by its customer's name
          -- and legal name too: "the office searches by the customer" was the
          -- stated way people actually look for a site.
          and (position(lower($1) in lower(s.name)) > 0
            or position(lower($1) in lower(s.address)) > 0
            or position(lower($1) in lower(c.name)) > 0
            or position(lower($1) in lower(coalesce(c.legal_name, ''))) > 0)
        order by s.name
        limit $2`,
      [term, limit],
    );

    const tickets = await database.query<TicketHit>(
      `select t.id, t.title, t.status::text as status, t.priority::text as priority,
              t.site_id, s.name as site_name, t.created_at
         from public.tickets t
         join public.sites s on s.id = t.site_id
        where t.deleted_at is null${demoFilter(context, 't')}
          and (position(lower($1) in lower(t.title)) > 0
            or position(lower($1) in lower(coalesce(t.description, ''))) > 0)
        order by t.created_at desc
        limit $2`,
      [term, limit],
    );

    /*
     * Leads, but only for the roles that hold the CRM row.
     *
     * `global_search` is granted to a senior technician as well as to
     * management and the office, and `leads` is not. So the group is asked for
     * conditionally rather than filtered afterwards: a senior technician
     * searching for a company name gets the customers and sites they may
     * already read, and no group at all for the one they may not — which is
     * the same answer they would get from the lead endpoints directly.
     */
    const mayReadLeads = checkAuthorization({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'leads',
      action: 'read',
    }).allowed;

    const leads = mayReadLeads
      ? await database.query<LeadHit>(
          `select l.id, l.business_name, l.contact_name, l.phone, l.stage::text as stage,
                  l.source::text as source, l.converted_site_id
             from public.leads l
            where l.deleted_at is null${demoFilter(context, 'l')}
              and (position(lower($1) in lower(l.business_name)) > 0
                or position(lower($1) in lower(coalesce(l.contact_name, ''))) > 0
                or position(lower($1) in lower(coalesce(l.phone, ''))) > 0
                or position(lower($1) in lower(coalesce(l.email, ''))) > 0)
            order by l.created_at desc
            limit $2`,
          [term, limit],
        )
      : [];

    const visits = await database.query<VisitHit>(
      `select v.id, v.site_id, s.name as site_name, v.scheduled_date,
              v.scheduled_start_time, v.status::text as status
         from public.visits v
         join public.sites s on s.id = v.site_id
        where v.deleted_at is null and s.deleted_at is null${demoFilter(context, 'v')}
          and (position(lower($1) in lower(s.name)) > 0
            or position($1 in v.scheduled_date::text) > 0)
        order by v.scheduled_date desc, v.scheduled_start_time desc
        limit $2`,
      [term, limit],
    );

    return {
      status: 200,
      body: success(
        {
          query: term,
          customers: customers.map((row) => ({
            id: row.id,
            name: row.name,
            legal_name: row.legal_name,
            status: row.status,
            site_count: Number(row.site_count),
          })),
          sites,
          // Present but empty for a role that may search and may not read
          // leads, so a client can render the group without branching on who
          // is signed in.
          leads,
          tickets: tickets.map((row) => ({
            id: row.id,
            title: row.title,
            status: row.status,
            priority: row.priority,
            site_id: row.site_id,
            site_name: row.site_name,
            created_at: toIsoString(row.created_at),
          })),
          visits,
        },
        meta,
      ),
    };
  },
};

export const searchRoutes = [globalSearchRoute];
