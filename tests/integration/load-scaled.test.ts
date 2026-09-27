import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { Router, allRoutes, deepHealth } from '@argaman/server-core';
import type { Database, SqlExecutor } from '@argaman/server-core';

import { callerFromBearer, pgDatabase, recordingStorage } from '../helpers/api.ts';
import { REPO_ROOT, createPool } from '../helpers/database.ts';
import { createEmployee, truncateAll } from '../helpers/factories.ts';
import { LOAD_SCALE, buildDataset } from '../helpers/scaled-dataset.ts';
import type { Dataset } from '../helpers/scaled-dataset.ts';

/**
 * The hot endpoints at the scale PERFORMANCE.md section 6 calls the
 * comfortable ceiling: 2,000 customers, 5,000 sites, 100,000 visits, 20,000
 * tickets, 50,000 audit rows and the rest (`tests/helpers/scaled-dataset.ts`).
 *
 * Not part of the normal suite — building the data and walking every list
 * takes minutes. Run it with
 *
 *   ARGAMAN_LOAD_TEST=1 npx vitest run --project integration tests/integration/load-scaled.test.ts
 *
 * What it does, through the real router against the real schema:
 *
 *   * times each endpoint (p50 / p95 of 30 calls after 3 to warm up);
 *   * counts the queries each request makes at page size 10 and at 200 — a
 *     count that grows with the page is an N+1;
 *   * EXPLAINs the slowest query of each request, as the handler ran it;
 *   * walks every big list to its end at the page ceiling and checks that no
 *     row is missing and none repeats.
 *
 * The numbers measure this machine's embedded Postgres with no network and no
 * token check; they are for comparing against each other and against the
 * next run, not a promise about Staging. The table goes to the console and to
 * `test-reports/load-scaled.md`; PERFORMANCE.md section 9 carries a copy.
 */

const ENABLED = process.env['ARGAMAN_LOAD_TEST'] === '1';

let pool: Pool;
let owner: { employeeId: string; authUserId: string };
let dataset: Dataset;
let router: Router;
let recording: { text: string; params: readonly unknown[] }[] | null = null;
let clock: Date | undefined;
const report: string[] = [];

function countingDatabase(real: Database): Database {
  const wrap = (executor: SqlExecutor): SqlExecutor => ({
    query: <TRow>(text: string, params?: readonly unknown[]) => {
      recording?.push({ text, params: params ?? [] });
      return executor.query<TRow>(text, params);
    },
  });
  return { ...wrap(real), transaction: (work) => real.transaction((tx) => work(wrap(tx))) };
}

async function call(path: string): Promise<{
  status: number;
  body: unknown;
  queries: { text: string; params: readonly unknown[] }[];
}> {
  const [pathname, search = ''] = path.split('?');
  recording = [];
  const response = await router.handle({
    method: 'GET',
    path: pathname!,
    query: new URLSearchParams(search),
    body: undefined,
    headers: new Headers({ Authorization: `Bearer ${owner.authUserId}` }),
  });
  const queries = recording;
  recording = null;
  return { status: response.status, body: response.body, queries };
}

function percentile(sorted: readonly number[], p: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)]!;
}

interface Endpoint {
  name: string;
  path: () => string;
  /** The budget class in PERFORMANCE.md section 2, in ms at p95. */
  budget: number;
  /** A list whose query count is compared at page size 10 and 200. */
  list?: boolean;
}

const ENDPOINTS: Endpoint[] = [
  { name: 'sites, first page', path: () => '/sites', budget: 300, list: true },
  { name: 'customers, first page', path: () => '/customers', budget: 300, list: true },
  {
    name: 'visits, one week',
    path: () => '/visits?from=2026-03-01&to=2026-03-07',
    budget: 300,
    list: true,
  },
  { name: 'tickets, first page', path: () => '/tickets', budget: 300, list: true },
  { name: 'SOS, open', path: () => '/sos?open_only=true', budget: 300, list: true },
  {
    name: "a site's charges",
    path: () => `/sites/${dataset.busySiteId}/charges`,
    budget: 300,
    list: true,
  },
  { name: 'finance dashboard', path: () => '/financial-dashboard', budget: 800 },
  { name: 'business summary', path: () => '/business-summary', budget: 800 },
  { name: 'search', path: () => `/search?q=${encodeURIComponent('אלון')}`, budget: 500 },
  { name: 'audit log, first page', path: () => '/audit-log', budget: 300, list: true },
  { name: 'inbox, first page', path: () => '/notifications', budget: 300, list: true },
  { name: 'expenses, first page', path: () => '/expenses', budget: 300, list: true },
  { name: 'expense totals', path: () => '/expenses/totals', budget: 800 },
  { name: 'leads, first page', path: () => '/leads', budget: 300, list: true },
  { name: 'CRM dashboard', path: () => '/crm/dashboard', budget: 800 },
  { name: 'quotes, first page', path: () => '/quotes', budget: 300, list: true },
];

describe.skipIf(!ENABLED)('the hot endpoints at the comfortable ceiling', () => {
  beforeAll(async () => {
    pool = createPool(inject('databaseUrl'));
    const real = pgDatabase(pool);
    router = new Router({
      database: countingDatabase(real),
      storage: recordingStorage(),
      // The harness's bare-id bearer, as tests/helpers/api.ts reads it.
      authenticate: (headers) => {
        const token = headers.get('Authorization')?.slice('Bearer '.length) ?? '';
        return Promise.resolve(token === '' ? null : callerFromBearer(token));
      },
      newRequestId: () => randomUUID(),
      now: () => clock ?? new Date(),
    });
    for (const route of allRoutes) router.register(route);

    await truncateAll(pool);
    owner = await createEmployee(pool, 'owner_admin');
    const started = performance.now();
    dataset = await buildDataset(pool, LOAD_SCALE, owner);
    const built = Math.round((performance.now() - started) / 1000);
    const counts: string[] = [];
    for (const table of [
      'customers',
      'sites',
      'visits',
      'tickets',
      'sos_requests',
      'charges',
      'audit_log',
      'notification_deliveries',
      'expenses',
      'leads',
      'quotes',
    ]) {
      const { rows } = await pool.query<{ n: string }>(
        `select count(*)::text as n from public.${table}`,
      );
      counts.push(`${table} ${rows[0]!.n}`);
    }
    report.push(`Dataset built in ${String(built)} s: ${counts.join(', ')}`, '');
  }, 900_000);

  afterAll(async () => {
    const text = report.join('\n');
    console.log(`\n${text}\n`);
    const directory = join(REPO_ROOT, 'test-reports');
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'load-scaled.md'), `${text}\n`);
    await pool.end();
  });

  it('times each hot endpoint, counts its queries and explains the slowest', async () => {
    const rows: string[] = [
      '| Endpoint | p50 ms | p95 ms | Budget p95 | Queries (page 10 / 200) | Slowest query, plan |',
      '|---|---|---|---|---|---|',
    ];
    const plans: string[] = [];
    const nPlusOne: string[] = [];
    const overBudget: string[] = [];

    for (const endpoint of ENDPOINTS) {
      const path = endpoint.path();
      const timings: number[] = [];
      let queries: { text: string; params: readonly unknown[] }[] = [];

      for (let attempt = 0; attempt < 33; attempt += 1) {
        // Search is the one throttled read; each call gets its own minute.
        clock = new Date(Date.UTC(2026, 8, 27, 8, 0, 0) + attempt * 61_000);
        const started = performance.now();
        const response = await call(path);
        const elapsed = performance.now() - started;
        expect(response.status, `${path}: ${JSON.stringify(response.body).slice(0, 200)}`).toBe(
          200,
        );
        if (attempt >= 3) timings.push(elapsed);
        queries = response.queries;
      }
      clock = undefined;
      timings.sort((a, b) => a - b);
      const p50 = percentile(timings, 50);
      const p95 = percentile(timings, 95);
      if (p95 > endpoint.budget) overBudget.push(`${endpoint.name}: ${p95.toFixed(1)} ms`);

      let counts = String(queries.length);
      if (endpoint.list === true) {
        const separator = path.includes('?') ? '&' : '?';
        const small = await call(`${path}${separator}limit=10`);
        const large = await call(`${path}${separator}limit=200`);
        counts = `${String(small.queries.length)} / ${String(large.queries.length)}`;
        if (large.queries.length > small.queries.length) {
          nPlusOne.push(`${endpoint.name}: ${counts}`);
        }
      }

      // The slowest statement of one request, timed alone and explained.
      let slowest = { text: '', params: [] as readonly unknown[], ms: -1 };
      for (const query of queries) {
        const started = performance.now();
        await pool.query(query.text, query.params as unknown[]);
        const ms = performance.now() - started;
        if (ms > slowest.ms) slowest = { ...query, ms };
      }
      const explained = await pool.query<{ 'QUERY PLAN': string }>(
        `explain (analyze, costs off, timing off, summary on) ${slowest.text}`,
        slowest.params as unknown[],
      );
      const plan = explained.rows.map((row) => row['QUERY PLAN']);
      const scans = [
        ...new Set(
          plan
            .map((line) =>
              /(Seq Scan|Index Only Scan|Index Scan Backward|Index Scan|Bitmap Heap Scan)(?: using \w+)? on (\w+)/.exec(
                line,
              ),
            )
            .filter((match): match is RegExpExecArray => match !== null)
            .map((match) => `${match[1]!} ${match[2]!}`),
        ),
      ];
      rows.push(
        `| ${endpoint.name} | ${p50.toFixed(1)} | ${p95.toFixed(1)} | ${String(endpoint.budget)} | ${counts} | ${slowest.ms.toFixed(1)} ms: ${scans.join(', ')} |`,
      );
      plans.push(`### ${endpoint.name}`, '```', slowest.text.trim(), '', ...plan, '```', '');
    }

    report.push(...rows, '', ...plans);
    if (overBudget.length > 0) report.push(`Over budget: ${overBudget.join('; ')}`);

    // An N+1 is a structural fault whatever the machine: a list that asks the
    // database once per row gets slower with every row it shows.
    expect(nPlusOne).toEqual([]);
  }, 900_000);

  it('keeps the deep health check cheap enough for a monitor to poll', async () => {
    // A queue with some history: failed, exhausted and pending rows beside
    // the delivered ones the dataset already has.
    await pool.query(
      `insert into public.notification_deliveries
         (business_event_id, recipient_type, recipient_employee_id, channel, status, title, body,
          retry_count, next_retry_at, failure_reason, created_at)
       select (select business_event_id from public.notification_deliveries limit 1),
              'employee', $1, 'push',
              (array['pending','failed','failed']::public.notification_delivery_status[])[1 + g % 3],
              't', 'b', case when g % 3 = 0 then 0 else 5 end, null,
              case when g % 3 = 0 then null else 'the push provider answered 503' end,
              now() - make_interval(mins => g % 600)
         from generate_series(0, 2999) g`,
      [owner.employeeId],
    );
    const database = pgDatabase(pool);
    const timings: number[] = [];
    for (let attempt = 0; attempt < 23; attempt += 1) {
      const started = performance.now();
      const health = await deepHealth(database, { channels: ['in_app', 'push'] });
      if (attempt >= 3) timings.push(performance.now() - started);
      expect(health.database.reachable).toBe(true);
    }
    timings.sort((a, b) => a - b);
    report.push(
      '',
      `Deep health check (/health/deep): p50 ${percentile(timings, 50).toFixed(1)} ms, ` +
        `p95 ${percentile(timings, 95).toFixed(1)} ms over 20 runs`,
    );
  }, 300_000);

  it.each([
    ['sites', '/sites', `select id from public.sites where deleted_at is null`],
    ['customers', '/customers', `select id from public.customers where deleted_at is null`],
    ['tickets', '/tickets', `select id from public.tickets where deleted_at is null`],
    ['SOS calls', '/sos', `select id from public.sos_requests where deleted_at is null`],
    ['the audit trail', '/audit-log', `select id from public.audit_log`],
    [
      'the inbox',
      '/notifications',
      `select id from public.notification_deliveries where channel = 'in_app'`,
    ],
    ['expenses', '/expenses', `select id from public.expenses`],
    ['leads', '/leads', `select id from public.leads where deleted_at is null`],
    ['quotes', '/quotes', `select id from public.quotes`],
    [
      'a month of visits',
      '/visits?from=2026-03-01&to=2026-03-31',
      `select id from public.visits where deleted_at is null
         and scheduled_date between '2026-03-01' and '2026-03-31'`,
    ],
  ])(
    'walks %s to the end at the page ceiling: every row once',
    async (_name, path, expectedSql) => {
      const started = performance.now();
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const separator = path.includes('?') ? '&' : '?';
        const response = await call(
          `${path}${separator}limit=200${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`,
        );
        expect(response.status).toBe(200);
        const page = response.body as {
          data: { items: { id: string }[] };
          meta: { next_cursor: string | null };
        };
        seen.push(...page.data.items.map((item) => item.id));
        cursor = page.meta.next_cursor;
        pages += 1;
      } while (cursor !== null && pages < 2_000);

      const { rows } = await pool.query<{ id: string }>(expectedSql);
      expect(new Set(seen).size).toBe(seen.length);
      expect(seen.length).toBe(rows.length);
      expect(new Set(seen)).toEqual(new Set(rows.map((row) => row.id)));
      report.push(
        `Walked ${path}: ${String(seen.length)} rows in ${String(pages)} pages, ` +
          `${String(Math.round(performance.now() - started))} ms`,
      );
    },
    600_000,
  );
});

describe.skipIf(ENABLED)('the load test', () => {
  it('is skipped unless ARGAMAN_LOAD_TEST=1', () => {
    expect(ENABLED).toBe(false);
  });
});
