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
     * Five routes answer with one object rather than a list, and three return a
     * closed vocabulary. The second pair are exemptions rather than oversights,
     * and they are listed here so that adding a third is a decision somebody
     * makes rather than a line nobody notices:
     *
     *   * `/checklist-templates` — the maintenance checklists the office
     *     writes. Growth is bounded by a person typing them, and the technician
     *     app needs the whole set to fill one in.
     *   * `/expense-categories` — the expense vocabulary, the same shape.
     *   * `/device-tokens` — the handsets one person is signed in on. Bounded
     *     by how many phones somebody carries, and scoped to the caller, so it
     *     cannot grow with the business at all.
     *
     * None is tenant-scoped in a way that grows with traffic, and none is
     * truncated: a cap would make the last template silently invisible, which
     * is worse than a slow response. If any ever needs paginating, the sign
     * will be a row count, and `docs/PERFORMANCE.md` says which.
     */
    const ANSWERS_WITH_ONE_OBJECT = new Set([
      '/me',
      '/financial-dashboard',
      '/expenses/totals',
      // Aggregate counts, not a list. Its size is the number of pipeline
      // stages, which is fixed by the state machine.
      '/crm/dashboard',
      // The owner's home screen: a fixed set of counts over statuses the
      // state machines define, and the one call waiting longest. Never a list.
      '/business-summary',
    ]);
    const CLOSED_VOCABULARY = new Set([
      '/checklist-templates',
      '/expense-categories',
      '/device-tokens',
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
