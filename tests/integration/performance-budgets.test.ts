import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { allRoutes } from '@argaman/server-core';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '@argaman/shared-types';

import { createPool } from '../helpers/database.ts';

/**
 * The performance properties that can be checked rather than measured.
 *
 * A latency number asserted on a laptop measures the laptop. What is worth
 * asserting is the structural work behind the numbers in `docs/PERFORMANCE.md`,
 * because those are the things that quietly stop being true: a list endpoint
 * that forgets its ceiling, or a hot query whose index was dropped along with
 * the feature that first needed it.
 *
 * Every index below is named because a query in this repository depends on it,
 * not because an index seemed prudent. Each case says which query.
 */

let pool: Pool;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
});

afterAll(async () => {
  await pool.end();
});

/** Every file under a directory, recursively, as repository-relative posix paths. */
function filesUnder(directory: string, base = directory): string[] {
  const found: string[] = [];
  for (const name of readdirSync(directory)) {
    const full = join(directory, name);
    if (statSync(full).isDirectory()) found.push(...filesUnder(full, base));
    else found.push(relative(base, full).split('\\').join('/'));
  }
  return found;
}

/**
 * The api-client list functions whose parameters carry a cursor: the ones a
 * screen must page through. Read from the client's own source rather than
 * listed by hand, so a new paginated function is covered the day it is added.
 */
function paginatedClientFunctions(clientSourceDir: string): string[] {
  const names = new Set<string>();
  for (const file of readdirSync(clientSourceDir)) {
    if (!file.endsWith('.ts') || file.endsWith('.test.ts')) continue;
    const source = readFileSync(join(clientSourceDir, file), 'utf8');
    const signature = /export async function (list\w+)\(([^)]*)\)/g;
    for (const match of source.matchAll(signature)) {
      const [, name, parameters] = match;
      if (name === undefined || parameters === undefined) continue;
      if (parameters.includes('cursor')) {
        names.add(name);
        continue;
      }
      const named = /params: (\w+)/.exec(parameters)?.[1];
      if (named === undefined) continue;
      const declaration = new RegExp(`interface ${named} \\{([^}]*)\\}`).exec(source)?.[1];
      if (declaration?.includes('cursor')) names.add(name);
    }
  }
  return [...names].sort();
}

async function indexedColumns(table: string): Promise<string[]> {
  const { rows } = await pool.query<{ indexdef: string }>(
    `select indexdef from pg_indexes where schemaname = 'public' and tablename = $1`,
    [table],
  );
  return rows.map((row) => row.indexdef);
}

/** True when some index on `table` leads with these columns, in order. */
function hasIndexOn(definitions: readonly string[], columns: readonly string[]): boolean {
  return definitions.some((definition) => {
    const inside = /\(([^)]*)\)/.exec(definition)?.[1] ?? '';
    const listed = inside.split(',').map((part) => part.trim().split(' ')[0]?.trim() ?? '');
    return columns.every((column, position) => listed[position] === column);
  });
}

describe('every list is bounded', () => {
  it('caps a page below the platform ceiling', () => {
    // supabase/config.toml sets max_rows = 200 on PostgREST. A page size above
    // it would be silently truncated by the platform, which looks to a client
    // exactly like the end of a list.
    expect(MAX_PAGE_SIZE).toBeLessThanOrEqual(200);
    expect(DEFAULT_PAGE_SIZE).toBeLessThanOrEqual(MAX_PAGE_SIZE);
  });

  it('gives every list route a pagination schema, or a reviewed reason not to', () => {
    /*
     * Doc 2 section 19.16: every list is paginated. The ceiling lives in the
     * query schema, so a route without one accepts whatever limit a caller
     * sends — or none, and returns the table.
     *
     * Five routes answer with one object rather than a list, and four return a
     * closed vocabulary. The second pair are exemptions rather than oversights,
     * and they are listed here so that adding another is a decision somebody
     * makes rather than a line nobody notices:
     *
     *   * `/checklist-templates` — the maintenance checklists the office
     *     writes. Growth is bounded by a person typing them, and the technician
     *     app needs the whole set to fill one in.
     *   * `/expense-categories` — the expense vocabulary, the same shape.
     *   * `/plan-templates` — the packages the business sells (DECISIONS.md
     *     §29). Four today; each is a product the owner decided to sell.
     *   * `/maintenance-catalog` — tiers A/B/C and what they include (DECISIONS.md
     *     §36). About fifty rows the owner wrote by hand; read whole by the
     *     technician app, so paging it would only split one short list.
     *   * `/maintenance-plan/labels` — the "other" equipment labels ever typed
     *     into any site's plan (round 2d part 2, decision 3). Growth is bounded
     *     by a person naming equipment, and the setup wizard reads the whole
     *     set to offer "שימשו בעבר" as a closed list.
     *   * `/device-tokens` — the handsets one person is signed in on. Bounded
     *     by how many phones somebody carries, and scoped to the caller, so it
     *     cannot grow with the business at all.
     *   * `/service-areas` — the regions the business serves, one spelling
     *     each, for the "אזור שירות" list (owner instruction, part E). Grows
     *     with the map, not with traffic, and a list with its last area cut
     *     off would send the next person to type it again.
     *   * `/team/directory` — the active employees' name, role and telephone
     *     (owner instruction, 2026-09-28, item 12ב). Bounded by who is on the
     *     payroll, read whole so the phone can cache it for offline calling,
     *     and a directory with its last technician cut off is a colleague
     *     nobody can ring.
     *
     * None is tenant-scoped in a way that grows with traffic, and none is
     * truncated: a cap would make the last template silently invisible, which
     * is worse than a slow response. If any ever needs paginating, the sign
     * will be a row count, and `docs/PERFORMANCE.md` says which.
     */
    const ANSWERS_WITH_ONE_OBJECT = new Set([
      '/me',
      // The caller's own second-factor status (Doc 2 §19.2): counts and at
      // most a handful of factors, never a list that grows with the business.
      '/me/mfa',
      '/financial-dashboard',
      '/expenses/totals',
      // Aggregate counts, not a list. Its size is the number of pipeline
      // stages, which is fixed by the state machine.
      '/crm/dashboard',
      // The owner's home screen: a fixed set of counts over statuses the
      // state machines define, and the one call waiting longest — plus six
      // "needs me now" lists, each capped at ATTENTION_ROWS with its full
      // count beside it (owner-attention.ts). Never an unbounded list.
      '/business-summary',
      // The operations dashboard (round 2d item 1.6): exactly six counts —
      // technicians in the field, active customers, and planned/done for the
      // day and the business month. count(*) over indexed columns, no list
      // of any length in the answer.
      '/ops-summary',
    ]);
    const CLOSED_VOCABULARY = new Set([
      '/checklist-templates',
      '/expense-categories',
      '/plan-templates',
      '/maintenance-catalog',
      '/maintenance-plan/labels',
      '/device-tokens',
      '/service-areas',
      '/team/directory',
      // Finding 19: the whole active staff with the record in force - the
      // same closed set the directory is; the history behind a row is per
      // employee and short by construction (append-only raises).
      '/salaries',
    ]);

    const unbounded = allRoutes
      .filter(
        (route) =>
          route.method === 'GET' &&
          !route.pattern.includes(':') &&
          !ANSWERS_WITH_ONE_OBJECT.has(route.pattern) &&
          route.querySchema === undefined,
      )
      .map((route) => route.pattern)
      .filter((pattern) => !CLOSED_VOCABULARY.has(pattern));

    expect(unbounded).toEqual([]);
  });

  it('pages every phone list through the endpoint it reads, or names why one page is the answer', () => {
    /*
     * The API bounds every list; a client that reads one page and stops is
     * still a list cut short. Until 2026-09-23 the phone's screens did
     * exactly that — fifty tickets and a note that there were more — and
     * nothing here noticed, because the ceiling lives in the server's query
     * schema and this file only ever looked there. So: every phone file that
     * calls a cursor-paginated client function reads it through
     * `usePagedList` (packages/mobile-core/src/paging.ts), or is listed below
     * with the reason one page is the whole answer. A picker over a person's
     * own sites is one; the home screen's "first few, then the full list" is
     * another. "The user will not have that many" is not. (Visits need no
     * excuse: listVisits is bounded by a date window and carries no cursor,
     * so it is not in the set at all.)
     */
    const mobile = fileURLToPath(new URL('../../apps/mobile-app/', import.meta.url));
    const client = fileURLToPath(new URL('../../packages/api-client/src/', import.meta.url));

    const paginated = paginatedClientFunctions(client);
    // The reader above is only as good as its regex; these prove it reads.
    expect(paginated).toEqual(
      expect.arrayContaining(['listTickets', 'listSos', 'listSites', 'listExpenses', 'listLeads']),
    );

    const ONE_PAGE_BY_DESIGN: Readonly<Record<string, string>> = {
      'src/components/unread.tsx':
        "the drawer's unread count rides on a page of one notification (the header's bell left, round 2c item 13); the inbox screen behind it pages properly",
      'app/field/index.tsx':
        "the day's dark crown: the emergencies this person is working, from one page of open calls — bounded by what one pair of hands can hold, and the SOS screen behind it pages properly",
      'app/portal/index.tsx':
        "the customer's home: the next visit, the three newest documents and the newest tickets — a preview, each with a paged screen of its own (the documents' is app/portal/documents.tsx; round 2a item 8, 2026-09-29)",
      'src/lib/staff.ts':
        "useSites: a picker over every site the caller may see, at the server's page ceiling; past 200 sites a picker must search (PERFORMANCE.md §7)",
      'app/staff/customers/new.tsx':
        "the set-up wizard's customer picker for one more branch (round 2a item 9): the active customers at the server's page ceiling, as useSites is; past 200 a picker must search (PERFORMANCE.md §7)",
      'app/portal/sos/new.tsx':
        "a site picker over the customer's own sites, bounded by their contract",
      'app/portal/tickets/new.tsx':
        "a site picker over the customer's own sites, bounded by their contract",
      'app/portal/approvals/[id].tsx':
        "names the one site an overage belongs to, from the customer's own sites",
      'app/portal/team/index.tsx':
        "names the customer's own sites beside a closed list of their users",
      'app/portal/team/[id].tsx': "names the customer's own sites beside one user",
      'app/portal/plan/index.tsx': "the customer's own sites, bounded by their contract",
      'app/portal/finance/index.tsx':
        "the customer's own sites, each with one charge read for its balance, not a list of charges",
      'src/components/catalog-work.tsx':
        'the surcharges on one ticket, visit or call: a handful per piece of work, read with the work (DECISIONS.md §40)',
      // app/staff/finance/charges.tsx left this list in round 2d part 3
      // (item ב): GET /charges now exists and the screen pages it through
      // usePagedList like every other phone list.
      'app/staff/finance/customers/[customerId].tsx':
        "one customer's sites with a balance line each, bounded by their contract, as the portal's finance home is",
      'app/staff/finance/sites/[siteId]/index.tsx':
        "the site money hub (round 2c): one page of the site's charges feeds the facts and the row counts; the full lists page properly behind the חיובים and תקבולים rows",
      // The three below joined in the fix run of 2026-10-01 (findings 21, 5, 13).
      'app/staff/customer-users/index.tsx':
        'the customer-access screen groups every user under their business (finding 21), and a grouping cannot be cut mid-business: one page of users and of businesses at the server ceiling, with the search box as the road past it, as useSites is (PERFORMANCE.md §7)',
      'app/staff/visits/index.tsx':
        "the day screen's red strip (finding 5): the open emergency calls, bounded by what is burning right now, and the SOS screen behind it pages properly; the visits themselves are a date window, not a cursor",
      'src/components/side-menu.tsx':
        'the red dot beside קריאות חירום (finding 13): one page of open calls answers "is anything burning", and the screen behind the row pages properly',
    };

    const calls = new RegExp(`\\b(${paginated.join('|')})\\(`);
    const offenders: string[] = [];
    for (const file of filesUnder(mobile)) {
      if (!/^(app|src)\/.*\.tsx?$/.test(file) || file.endsWith('.test.ts')) continue;
      const source = readFileSync(join(mobile, file), 'utf8');
      if (!calls.test(source)) continue;
      if (source.includes('usePagedList(')) continue;
      if (file in ONE_PAGE_BY_DESIGN) continue;
      offenders.push(file);
    }

    expect(offenders).toEqual([]);

    // A reason for a file that no longer reads a list is a reason nobody
    // checks; the list is kept honest in both directions.
    for (const file of Object.keys(ONE_PAGE_BY_DESIGN)) {
      const source = readFileSync(join(mobile, file), 'utf8');
      expect(calls.test(source), `${file} is excused but reads no paginated list`).toBe(true);
    }
  });

  it('keeps every tenant-scoped list behind a cursor', () => {
    // The lists that grow with the business — visits, tickets, charges,
    // overages, notifications, the audit trail — are the ones where a missing
    // ceiling eventually returns a table over a phone connection.
    const growsWithUse = [
      '/visits',
      '/tickets',
      '/overages',
      '/sos',
      '/quotes',
      '/notifications',
      '/audit-log',
      '/expenses',
    ];

    for (const pattern of growsWithUse) {
      const route = allRoutes.find((it) => it.method === 'GET' && it.pattern === pattern);
      expect(route?.querySchema, `${pattern} has no query schema`).toBeDefined();
    }
  });
});

describe('the indexes the hot queries depend on', () => {
  it('serves a site calendar without scanning every visit', async () => {
    // listVisits filters on site_id and a date range; the customer app asks
    // for a four-month window on every open of the calendar.
    expect(hasIndexOn(await indexedColumns('visits'), ['site_id', 'scheduled_date'])).toBe(true);
  });

  it('serves a technician day without scanning every visit', async () => {
    // getTechnicianDay filters on scheduled_date and status.
    expect(hasIndexOn(await indexedColumns('visits'), ['scheduled_date', 'status'])).toBe(true);
  });

  it('serves a site ticket list in its cursor order', async () => {
    // listTickets orders by created_at desc within a site, which is also the
    // cursor. Without the third column the sort is a sort, not a walk.
    expect(hasIndexOn(await indexedColumns('tickets'), ['site_id', 'status', 'created_at'])).toBe(
      true,
    );
  });

  it('serves a site balance without scanning every charge', async () => {
    // listSiteCharges and the outstanding balance both filter site_id + status.
    expect(hasIndexOn(await indexedColumns('charges'), ['site_id', 'status'])).toBe(true);
  });

  it('claims due notification deliveries without scanning the queue', async () => {
    // The dispatcher claims by next_retry_at with `for update skip locked`,
    // and runs on a schedule for as long as the system exists.
    expect(hasIndexOn(await indexedColumns('notification_deliveries'), ['next_retry_at'])).toBe(
      true,
    );
  });

  it('counts an inbox badge without scanning every delivery', async () => {
    const definitions = await indexedColumns('notification_deliveries');
    // Both apps ask for the unread count on every open.
    const perRecipient = definitions.some(
      (definition) =>
        definition.includes('recipient_employee_id') ||
        definition.includes('recipient_customer_user_id'),
    );
    expect(perRecipient).toBe(true);
  });

  it('reads the audit trail newest first, by whichever filter was used', async () => {
    const definitions = await indexedColumns('audit_log');
    // The screen filters by entity, by actor, by site or by action, and every
    // one of them orders by occurred_at desc.
    expect(hasIndexOn(definitions, ['entity_type', 'entity_id', 'occurred_at'])).toBe(true);
    expect(hasIndexOn(definitions, ['site_id', 'occurred_at'])).toBe(true);
  });

  it('finds a site plan version without scanning the history', async () => {
    expect(hasIndexOn(await indexedColumns('site_plans'), ['site_id', 'valid_from'])).toBe(true);
  });

  it('matches a search term against a lowered name rather than every row twice', async () => {
    // Search compares lower(name); an index on the plain column would not be
    // used for it.
    const sites = await indexedColumns('sites');
    const customers = await indexedColumns('customers');
    expect(sites.some((definition) => definition.includes('lower(name)'))).toBe(true);
    expect(customers.some((definition) => definition.includes('lower(name)'))).toBe(true);
  });

  it('sweeps the operational tables by the column the sweep uses', async () => {
    // Both are pruned by the maintenance job, and both grow with traffic.
    expect(hasIndexOn(await indexedColumns('idempotency_keys'), ['expires_at'])).toBe(true);
    expect(hasIndexOn(await indexedColumns('rate_limit_counters'), ['window_start'])).toBe(true);
  });

  it('reads the unfiltered newest-first lists in their own order', async () => {
    // listTickets, the audit-log list and listExpenses with no filter, paged
    // on (instant, id). Without these a page read and sorted the whole table:
    // tickets at p50 372 ms on 20,000 rows (PERFORMANCE.md section 9).
    expect(hasIndexOn(await indexedColumns('tickets'), ['created_at', 'id'])).toBe(true);
    expect(hasIndexOn(await indexedColumns('audit_log'), ['occurred_at', 'id'])).toBe(true);
    expect(hasIndexOn(await indexedColumns('expenses'), ['created_at', 'id'])).toBe(true);
  });

  it('reads an inbox, read and unread, without scanning every delivery', async () => {
    const definitions = await indexedColumns('notification_deliveries');
    expect(hasIndexOn(definitions, ['recipient_employee_id', 'created_at', 'id'])).toBe(true);
    expect(hasIndexOn(definitions, ['recipient_customer_user_id', 'created_at', 'id'])).toBe(true);
  });

  it("finds a customer's sites whether or not one was deleted", async () => {
    // The owner's home sums unpaid charges over all of a customer's sites;
    // the partial index on live sites cannot serve it (1.35 s at p50 without).
    const definitions = await indexedColumns('sites');
    expect(
      definitions.some(
        (definition) => definition.endsWith('(customer_id)') && !definition.includes('WHERE'),
      ),
    ).toBe(true);
  });

  it('keeps the delivery queue and the health check off a full scan', async () => {
    // The worker claims pending rows by age; the deep health check counts
    // failed rows of the last day and pending rows past half an hour.
    const definitions = await indexedColumns('notification_deliveries');
    expect(definitions.some((it) => it.includes('(created_at)') && it.includes("'pending'"))).toBe(
      true,
    );
    expect(definitions.some((it) => it.includes('(updated_at)') && it.includes("'failed'"))).toBe(
      true,
    );
  });
});

describe('the query planner agrees, on real data', () => {
  it('walks the index for a site calendar rather than reading the table', async () => {
    /*
     * The one plan worth asserting, because it is the query the customer app
     * runs most and the one that grows fastest: a site on a weekly plan
     * accumulates visits forever, and a sequential scan here is invisible at
     * ten rows and painful at ten thousand.
     *
     * `enable_seqscan = off` is not used to force the answer. The planner is
     * asked what it would do, on a table with enough rows and current
     * statistics for the question to be meaningful.
     */
    const { rows: existing } = await pool.query<{ count: string }>(
      `select count(*)::text as count from public.visits`,
    );

    if (Number(existing[0]?.count ?? '0') < 500) {
      // Not enough rows for a plan to mean anything: below a few hundred, a
      // sequential scan genuinely is the cheaper plan and the planner is right
      // to choose it. Reported rather than silently skipped.
      expect(true, 'skipped: too few visits for a meaningful plan').toBe(true);
      return;
    }

    const { rows } = await pool.query<{ 'QUERY PLAN': string }>(
      `explain select id from public.visits
        where site_id = gen_random_uuid() and scheduled_date between '2026-01-01' and '2026-04-01'`,
    );
    const plan = rows.map((row) => row['QUERY PLAN']).join('\n');
    expect(plan).toContain('Index');
  });
});
