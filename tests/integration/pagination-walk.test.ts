import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { MAX_PAGE_SIZE } from '@argaman/shared-types';

import { createTestApi, errorCode } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import { createEmployee, truncateAll } from '../helpers/factories.ts';
import { SMALL_SCALE, buildDataset } from '../helpers/scaled-dataset.ts';
import type { Dataset } from '../helpers/scaled-dataset.ts';

/**
 * Every list, walked to its end one small page at a time.
 *
 * API_CONTRACTS.md section 6 chose cursors over offsets to "avoid skip and
 * duplicate issues". This holds each list to that: every row the caller may
 * see arrives exactly once — none twice, none missing — however the pages
 * fall. The dataset (`tests/helpers/scaled-dataset.ts`) is built to make them
 * fall badly: time-ordered rows share their timestamp in threes, with
 * microseconds a JavaScript Date cannot hold, and names repeat in Hebrew.
 *
 * Seven rows a page, so a list of ninety crosses a dozen boundaries and most
 * of them land inside a tie. The heavy version of this file, with the timings,
 * is `load-scaled.test.ts`.
 */

let pool: Pool;
let api: TestApi;
let owner: { employeeId: string; authUserId: string };
let dataset: Dataset;

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
  await truncateAll(pool);
  owner = await createEmployee(pool, 'owner_admin');
  dataset = await buildDataset(pool, SMALL_SCALE, owner);
}, 120_000);

afterAll(async () => {
  await pool.end();
});

interface Page {
  data: { items: { id: string }[] };
  meta: { next_cursor: string | null };
}

/** Follows next_cursor until it runs out, and returns every id in order. */
async function walk(path: string, limit: number): Promise<{ ids: string[]; pages: number }> {
  const ids: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  do {
    const separator = path.includes('?') ? '&' : '?';
    const url = `${path}${separator}limit=${String(limit)}${
      cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`
    }`;
    const response = await api.get(url, { as: owner.authUserId });
    expect(response.status, `${url}: ${JSON.stringify(response.body).slice(0, 300)}`).toBe(200);
    const page = response.body as Page;
    expect(page.data.items.length).toBeLessThanOrEqual(limit);
    ids.push(...page.data.items.map((item) => item.id));
    cursor = page.meta.next_cursor;
    pages += 1;
    if (pages > 500) throw new Error(`${path} never stopped paging`);
  } while (cursor !== null);
  return { ids, pages };
}

async function idsOf(sql: string, params: unknown[] = []): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(sql, params);
  return rows.map((row) => row.id);
}

function duplicates(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  return ids.filter((id) => (seen.has(id) ? true : (seen.add(id), false)));
}

const LISTS: { name: string; path: () => string; expected: () => Promise<string[]> }[] = [
  {
    name: 'customers, by Hebrew name',
    path: () => '/customers',
    expected: () => idsOf(`select id from public.customers where deleted_at is null`),
  },
  {
    name: 'sites, by Hebrew name',
    path: () => '/sites',
    expected: () => idsOf(`select id from public.sites where deleted_at is null`),
  },
  {
    name: 'tickets, newest first',
    path: () => '/tickets',
    expected: () => idsOf(`select id from public.tickets where deleted_at is null`),
  },
  {
    name: 'SOS calls, newest first',
    path: () => '/sos',
    expected: () => idsOf(`select id from public.sos_requests where deleted_at is null`),
  },
  {
    name: "a site's charges, newest first",
    path: () => `/sites/${dataset.busySiteId}/charges`,
    expected: () => idsOf(`select id from public.charges where site_id = $1`, [dataset.busySiteId]),
  },
  {
    // Round 2d part 3, item ב: the cross-customer list.
    name: "every customer's charges in one list, newest first",
    path: () => '/charges',
    expected: () => idsOf(`select id from public.charges`),
  },
  {
    name: 'the audit trail, newest first',
    path: () => '/audit-log',
    expected: () => idsOf(`select id from public.audit_log`),
  },
  {
    name: 'the inbox, newest first',
    path: () => '/notifications',
    expected: () =>
      idsOf(
        `select id from public.notification_deliveries
          where channel = 'in_app' and recipient_employee_id = $1`,
        [owner.employeeId],
      ),
  },
  {
    name: 'expenses, newest first',
    path: () => '/expenses',
    expected: () => idsOf(`select id from public.expenses`),
  },
  {
    name: 'leads, newest first',
    path: () => '/leads',
    expected: () => idsOf(`select id from public.leads where deleted_at is null`),
  },
  {
    name: 'quotes, newest first',
    path: () => '/quotes',
    expected: () => idsOf(`select id from public.quotes`),
  },
  {
    name: 'the notification sink, newest first',
    path: () => '/notification-sink',
    expected: () => idsOf(`select id from public.notification_sink`),
  },
  {
    name: 'visits in a date window, by date',
    path: () => '/visits?from=2026-01-01&to=2026-03-31',
    expected: () =>
      idsOf(
        `select id from public.visits
          where deleted_at is null and scheduled_date between '2026-01-01' and '2026-03-31'`,
      ),
  },
];

describe('walking every list to its end', () => {
  it.each(LISTS)('$name: every row once, none missing', async ({ path, expected }) => {
    const want = await expected();
    // The dataset puts enough rows behind every list for the walk to mean
    // something: at least a dozen pages of seven.
    expect(want.length).toBeGreaterThan(7 * 8);

    const { ids, pages } = await walk(path(), 7);

    expect(duplicates(ids)).toEqual([]);
    expect(ids.slice().sort()).toEqual(want.slice().sort());
    expect(pages).toBeGreaterThanOrEqual(Math.ceil(want.length / 7));
  });

  it.each(LISTS)('$name: the same rows at the largest page size', async ({ path, expected }) => {
    const want = await expected();
    const { ids } = await walk(path(), MAX_PAGE_SIZE);
    expect(ids.slice().sort()).toEqual(want.slice().sort());
  });
});

describe('the page size', () => {
  it.each(LISTS)('$name: refuses more than the ceiling, and nothing', async ({ path }) => {
    const base = path();
    const separator = base.includes('?') ? '&' : '?';
    for (const limit of [MAX_PAGE_SIZE + 1, 0, -1]) {
      const response = await api.get(`${base}${separator}limit=${String(limit)}`, {
        as: owner.authUserId,
      });
      expect(response.status, `limit=${String(limit)}`).toBe(422);
      expect(errorCode(response)).toBe('VALIDATION_FAILED');
    }
  });

  it('answers a page of the default size when none is asked for', async () => {
    const response = await api.get('/tickets', { as: owner.authUserId });
    expect((response.body as Page).data.items).toHaveLength(50);
  });
});

describe('a cursor that is not one', () => {
  it.each(['not-base64!', btoa('garbage'), btoa('2026-01-01T00:00:00Z\u0001not-a-uuid')])(
    'starts from the beginning rather than failing: %s',
    async (cursor) => {
      const response = await api.get(`/tickets?limit=5&cursor=${encodeURIComponent(cursor)}`, {
        as: owner.authUserId,
      });
      expect(response.status).toBe(200);
      expect((response.body as Page).data.items).toHaveLength(5);
    },
  );
});
