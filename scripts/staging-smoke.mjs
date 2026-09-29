#!/usr/bin/env node
/**
 * Direct-API smoke test of every role against Staging.
 *
 * The permission matrix is proven against a real database by the permission
 * suite; the screens are exercised by Playwright. What neither does is ask the
 * deployed API, as each of the six roles, for the things the matrix says they
 * may and may not have — and the 2026-09-22 QA round said so in as many words
 * ("direct API requests in the name of another role: not done at all"). This
 * script does that, plus the one flow no screen could exercise yet: a real
 * upload to the private bucket, its confirmation, a signed download of the
 * bytes, and the ticket closing with the photograph the rule requires.
 *
 * It prints a table and exits non-zero on any mismatch. Nothing it prints is
 * a credential: roles, paths, status codes, and counts. The table is also
 * written to `test-reports/role-smoke.md`, which the deploy workflow files in
 * `staging_e2e.reports` (scripts/file-staging-reports.mjs), so it can be read
 * from the database without this log.
 *
 * Environment (all required):
 *   STAGING_SUPABASE_URL, STAGING_SUPABASE_ANON_KEY, STAGING_API_BASE_URL
 *   E2E_<PERSONA>_EMAIL and E2E_<PERSONA>_PASSWORD for
 *   OWNER, OFFICE, TECHNICIAN, SENIOR_TECHNICIAN, CUSTOMER, SITE_EMPLOYEE
 *
 * Never point it at Production: it opens tickets.
 */
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** The table is the output of this script, not a debugging aid. */
function print(line) {
  process.stdout.write(`${String(line)}\n`);
}

const PERSONAS = {
  owner: 'OWNER',
  office: 'OFFICE',
  technician: 'TECHNICIAN',
  senior_technician: 'SENIOR_TECHNICIAN',
  customer: 'CUSTOMER',
  site_employee: 'SITE_EMPLOYEE',
};

function required(name) {
  const value = process.env[name];
  if (value === undefined || value === '') throw new Error(`${name} is not set.`);
  return value;
}

const SUPABASE_URL = required('STAGING_SUPABASE_URL').replace(/\/$/, '');
const ANON_KEY = required('STAGING_SUPABASE_ANON_KEY');
const API = required('STAGING_API_BASE_URL').replace(/\/$/, '');
if (/prod/i.test(API)) throw new Error('refusing to run against something named production');

async function signIn(persona) {
  const email = required(`E2E_${PERSONAS[persona]}_EMAIL`);
  const password = required(`E2E_${PERSONAS[persona]}_PASSWORD`);
  const response = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!response.ok) throw new Error(`sign-in as ${persona} answered ${response.status}`);
  const body = await response.json();
  return body.access_token;
}

async function api(token, method, path, body) {
  // A persona whose sign-in failed has no token; its calls go out unsigned,
  // are refused, and the refusals are rows the table shows beside the cause.
  const headers = { Accept: 'application/json' };
  if (token !== null) headers['Authorization'] = `Bearer ${token}`;
  if (method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    headers['Idempotency-Key'] = randomUUID();
  }
  const response = await fetch(`${API}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let parsed = null;
  try {
    parsed = await response.json();
  } catch {
    parsed = null;
  }
  return { status: response.status, body: parsed };
}

/**
 * Writes the report where the deploy workflow files it (test-reports/), so a
 * crash and a table alike reach staging_e2e.reports. Best effort: a run that
 * cannot write a file still prints its table.
 */
function writeReport(kind, body) {
  try {
    const directory = join(process.cwd(), 'test-reports');
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${kind}.md`), body);
  } catch (error) {
    print(`writing the report failed: ${String(error).slice(0, 120)}`);
  }
}

// A valid 1x1 JPEG, so a content check (Doc 2 section 19.8) sees a real image.
const JPEG_1X1 = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);

const rows = [];
let failures = 0;

function record(who, what, expected, actual, note = '') {
  const ok = expected === actual;
  if (!ok) failures += 1;
  rows.push(
    `| ${who} | ${what} | ${String(expected)} | ${String(actual)} | ${ok ? '✓' : '✗'} ${note} |`,
  );
}

async function expectStatus(token, who, method, path, expected, body) {
  const call = await api(token, method, path, body);
  const code = call.body?.error?.code ?? '';
  record(who, `${method} ${path.replace(/[0-9a-f-]{36}/g, ':id')}`, expected, call.status, code);
  return call;
}

// Whatever stops the run — a sign-in refused, a network error — is filed as
// the report, so an empty table never has to be interpreted.
process.on('uncaughtException', (error) => {
  writeReport('role-smoke', `crashed: ${String(error).slice(0, 500)}`);
  process.exit(1);
});
process.on('unhandledRejection', (error) => {
  writeReport('role-smoke', `crashed: ${String(error).slice(0, 500)}`);
  process.exit(1);
});

// A sign-in that fails is the first row of the table, not the end of the
// run: on 2026-09-23 one account answered 500 at sign-in on every deploy and
// took the other five personas' evidence with it.
const tokens = {};
for (const persona of Object.keys(PERSONAS)) {
  try {
    tokens[persona] = await signIn(persona);
    record(persona, 'sign-in', 'ok', 'ok');
  } catch (error) {
    tokens[persona] = null;
    record(persona, 'sign-in', 'ok', String(error instanceof Error ? error.message : error));
  }
}

// The sites each customer-side role can see, for the refusals that must be
// about the action rather than the tenant.
const employeeSites = (await api(tokens.site_employee, 'GET', '/sites')).body?.data?.items ?? [];
const ownerSites = (await api(tokens.customer, 'GET', '/sites')).body?.data?.items ?? [];
// Recorded, not just read: on 2026-09-27 this call failed with a 500 (a page
// ending on a Hebrew name) and every check that needs a site skipped silently.
const staffSites =
  (await expectStatus(tokens.owner, 'owner', 'GET', '/sites?limit=5', 200)).body?.data?.items ?? [];
const employeeSite = employeeSites[0]?.id ?? null;
const customerSite = ownerSites[0]?.id ?? null;
const anySite = staffSites[0]?.id ?? null;
record('site_employee', 'has at least one site on the access list', true, employeeSite !== null);
record('customer', 'has at least one site', true, customerSite !== null);

// --- site_employee versus primary_account_owner: the eight matrix rows ------
if (employeeSite !== null) {
  const t = tokens.site_employee;
  await expectStatus(t, 'site_employee', 'GET', `/sites/${employeeSite}`, 200);
  await expectStatus(t, 'site_employee', 'GET', '/tickets', 200);
  await expectStatus(t, 'site_employee', 'GET', '/visits', 200);
  await expectStatus(t, 'site_employee', 'GET', `/sites/${employeeSite}/charges`, 403);
  await expectStatus(t, 'site_employee', 'GET', `/sites/${employeeSite}/plan`, 403);
  await expectStatus(t, 'site_employee', 'GET', '/overages', 403);
  await expectStatus(t, 'site_employee', 'GET', '/customer-users', 403);
  await expectStatus(t, 'site_employee', 'GET', '/financial-dashboard', 403);
  await expectStatus(t, 'site_employee', 'GET', '/business-summary', 403);
  await expectStatus(t, 'site_employee', 'GET', '/leads', 403);
  await expectStatus(t, 'site_employee', 'GET', `/sites/${employeeSite}/internal-notes`, 403);
}
if (customerSite !== null) {
  const t = tokens.customer;
  await expectStatus(t, 'customer', 'GET', `/sites/${customerSite}/charges`, 200);
  await expectStatus(t, 'customer', 'GET', `/sites/${customerSite}/plan`, 200);
  await expectStatus(t, 'customer', 'GET', '/overages', 200);
  await expectStatus(t, 'customer', 'GET', '/customer-users', 200);
  await expectStatus(t, 'customer', 'GET', '/financial-dashboard', 403);
  await expectStatus(t, 'customer', 'GET', '/business-summary', 403);
  await expectStatus(t, 'customer', 'GET', '/leads', 403);
  await expectStatus(t, 'customer', 'GET', `/sites/${customerSite}/internal-notes`, 403);
}

// --- senior_technician: field authority, no money, no CRM -------------------
{
  const t = tokens.senior_technician;
  await expectStatus(t, 'senior_technician', 'GET', '/sos', 200);
  await expectStatus(t, 'senior_technician', 'GET', '/employees', 200);
  await expectStatus(t, 'senior_technician', 'GET', '/customers', 200);
  await expectStatus(t, 'senior_technician', 'GET', '/financial-dashboard', 403);
  await expectStatus(t, 'senior_technician', 'GET', '/business-summary', 403);
  await expectStatus(t, 'senior_technician', 'GET', '/expenses', 403);
  await expectStatus(t, 'senior_technician', 'GET', '/quotes', 403);
  await expectStatus(t, 'senior_technician', 'GET', '/leads', 403);
  await expectStatus(t, 'senior_technician', 'GET', '/overages', 403);
  if (anySite !== null) {
    await expectStatus(t, 'senior_technician', 'GET', `/sites/${anySite}/charges`, 403);
  }
}

// --- technician, office, owner ----------------------------------------------
{
  await expectStatus(tokens.technician, 'technician', 'GET', '/sites', 200);
  await expectStatus(tokens.technician, 'technician', 'GET', '/customers', 403);
  await expectStatus(tokens.technician, 'technician', 'GET', '/financial-dashboard', 403);
  await expectStatus(tokens.technician, 'technician', 'GET', '/business-summary', 403);
  await expectStatus(tokens.technician, 'technician', 'GET', '/leads', 403);
  await expectStatus(tokens.office, 'office', 'GET', '/quotes', 200);
  await expectStatus(tokens.office, 'office', 'GET', '/customers', 200);
  await expectStatus(tokens.office, 'office', 'GET', '/financial-dashboard', 403);
  await expectStatus(tokens.office, 'office', 'GET', '/business-summary', 403);
  // Open entry, closed financial view (DECISIONS.md §41, 2026-09-27): the
  // office reads expense rows, never payroll, and no total of any kind.
  const officeExpenses = await expectStatus(tokens.office, 'office', 'GET', '/expenses', 200);
  const officeCategories = await expectStatus(
    tokens.office,
    'office',
    'GET',
    '/expense-categories',
    200,
  );
  record(
    'office',
    'expense list and categories carry no payroll',
    true,
    Array.isArray(officeExpenses.body?.data?.items) &&
      Array.isArray(officeCategories.body?.data?.items) &&
      officeCategories.body.data.items.every((category) => category.is_payroll !== true),
  );
  await expectStatus(tokens.office, 'office', 'GET', '/expenses/totals', 403);
  await expectStatus(tokens.office, 'office', 'GET', '/expenses/imports', 403);
  await expectStatus(tokens.office, 'office', 'GET', '/technician-hour-cost', 403);
  await expectStatus(tokens.owner, 'owner', 'GET', '/technician-hour-cost', 200);
  const dashboard = await expectStatus(tokens.owner, 'owner', 'GET', '/financial-dashboard', 200);
  record(
    'owner',
    'dashboard carries receipts and expected_billing',
    true,
    dashboard.body?.data?.receipts !== undefined &&
      dashboard.body?.data?.expected_billing !== undefined,
  );
  await expectStatus(tokens.owner, 'owner', 'GET', '/customers', 200);
  const summary = await expectStatus(tokens.owner, 'owner', 'GET', '/business-summary', 200);
  record(
    'owner',
    'business summary carries the four rows of the home screen',
    true,
    summary.body?.data?.customers !== undefined &&
      summary.body?.data?.visits_today !== undefined &&
      summary.body?.data?.tickets_open !== undefined &&
      summary.body?.data?.sos_open !== undefined,
  );
  record(
    'owner',
    'dashboard receipts carry a net figure beside the gross',
    true,
    dashboard.body?.data?.receipts?.net_total !== undefined &&
      dashboard.body?.data?.charges?.net_total !== undefined,
  );
  /*
   * The owner's home, first layer (owner instruction, 2026-09-27, evening):
   * six "needs me now" lists, each a page of records and its full count; and
   * the first row of each list that has one opens a record that exists —
   * the same record the screen's row opens (client-core/owner-attention.ts).
   */
  const attention = summary.body?.data?.attention;
  const ATTENTION_LISTS = [
    'open_sos',
    'overages_awaiting_review',
    'unassigned_visits_tomorrow',
    'unbilled_work',
    'late_customers',
    'overdue_leads',
  ];
  record(
    'owner',
    'business summary carries the six "needs me now" lists',
    true,
    attention !== undefined &&
      ATTENTION_LISTS.every(
        (name) =>
          Array.isArray(attention[name]?.items) &&
          typeof attention[name]?.count === 'number' &&
          attention[name].items.length <= attention[name].count,
      ),
    `(${ATTENTION_LISTS.map((name) => `${name} ${String(attention?.[name]?.count ?? '?')}`).join(', ')})`,
  );
  const ATTENTION_TARGETS = {
    open_sos: (row) => `/sos/${row.id}`,
    overages_awaiting_review: (row) => `/overages/${row.id}`,
    unassigned_visits_tomorrow: (row) => `/visits/${row.id}`,
    unbilled_work: (row) => (row.needs_the_call ? `/sos/${row.id}` : `/sites/${row.site_id}`),
    late_customers: (row) => `/customers/${row.customer_id}`,
    overdue_leads: (row) => `/leads/${row.id}`,
  };
  for (const name of ATTENTION_LISTS) {
    const first = attention?.[name]?.items?.[0];
    if (first !== undefined) {
      await expectStatus(tokens.owner, 'owner', 'GET', ATTENTION_TARGETS[name](first), 200);
    }
  }
}

// --- the SOS billing queue, contract terms and the commitment (§37-§39) -----
{
  const queue = await expectStatus(
    tokens.owner,
    'owner',
    'GET',
    '/sos?awaiting_billing_decision=true&limit=200',
    200,
  );
  const waiting = queue.body?.data?.items ?? [];
  const callOne = waiting.some((call) => String(call.id).startsWith('61dcfcbe'));
  record(
    'owner',
    'every call awaiting a management decision is resolved, with no departure',
    true,
    Array.isArray(queue.body?.data?.items) &&
      waiting.every(
        (call) =>
          call.status === 'resolved' &&
          call.technician_departed_at === null &&
          call.billing_status === 'awaiting_management_decision',
      ),
    `(${String(waiting.length)} waiting; call 1 ${callOne ? 'among them' : 'not among them'})`,
  );
  if (anySite !== null) {
    const commitment = await expectStatus(
      tokens.office,
      'office',
      'GET',
      `/sos/arrival-commitment?site_id=${anySite}`,
      200,
    );
    record(
      'office',
      'the arrival commitment carries its start and target',
      true,
      typeof commitment.body?.data?.commitment_starts_at === 'string' &&
        typeof commitment.body?.data?.arrival_target_at === 'string',
    );
    await expectStatus(tokens.office, 'office', 'GET', `/sites/${anySite}/contract-terms`, 403);
    await expectStatus(tokens.owner, 'owner', 'GET', `/sites/${anySite}/contract-terms`, 200);
  }
}

// --- the demonstration month and the switch (DECISIONS.md §42) -------------
// Fixed ids from migration 20260927300100. Every check reads; the one write is
// the owner's own switch, turned off and put back as it was found.
{
  const HOTEL = 'de000002-0000-4000-8000-000000000005';
  const PAYROLL = 'de00000b-0000-4000-8000-000000000001';
  const owner = tokens.owner;
  const hotel = await expectStatus(owner, 'owner', 'GET', `/sites/${HOTEL}`, 200);
  record('owner', 'the demonstration month is loaded', true, hotel.status === 200);

  const terms = await expectStatus(owner, 'owner', 'GET', `/sites/${HOTEL}/contract-terms`, 200);
  const inForce = terms.body?.data?.current ?? null;
  record(
    'owner',
    'hotel terms: night coverage, agreed SOS rate 500',
    '500.00/true',
    `${String(inForce?.agreed_sos_rate)}/${String(inForce?.night_coverage)}`,
  );

  const quota = await expectStatus(
    owner,
    'owner',
    'GET',
    `/sites/${HOTEL}/quota?period=2026-09-01`,
    200,
  );
  record(
    'owner',
    'hotel quota for September: granted/used/remaining minutes',
    '960/945/15',
    `${String(quota.body?.data?.granted_minutes)}/${String(quota.body?.data?.used_minutes)}/${String(quota.body?.data?.remaining_minutes)}`,
  );

  const cost = await expectStatus(
    owner,
    'owner',
    'GET',
    '/technician-hour-cost?month=2026-09',
    200,
  );
  record(
    'owner',
    'hour cost for September is a number',
    'computed',
    String(cost.body?.data?.computed?.status),
    `(${String(cost.body?.data?.computed?.amount)} per hour)`,
  );
  const empty = await expectStatus(
    owner,
    'owner',
    'GET',
    '/technician-hour-cost?month=2026-07',
    200,
  );
  record(
    'owner',
    'hour cost for an empty month says there is not enough data',
    'insufficient_data',
    String(empty.body?.data?.computed?.status),
  );

  const officeList = await expectStatus(tokens.office, 'office', 'GET', '/expenses?limit=200', 200);
  record(
    'office',
    'the demonstration salary is not in the expense list',
    false,
    (officeList.body?.data?.items ?? []).some((row) => row.id === PAYROLL),
  );
  await expectStatus(tokens.office, 'office', 'GET', `/expenses/${PAYROLL}`, 404);
  await expectStatus(owner, 'owner', 'GET', `/expenses/${PAYROLL}`, 200);

  const me = await expectStatus(owner, 'owner', 'GET', '/me', 200);
  const original = me.body?.data?.show_demo_data;
  record('owner', '/me carries the switch', 'boolean', typeof original);
  if (typeof original === 'boolean') {
    await expectStatus(owner, 'owner', 'PATCH', '/me/preferences', 200, { show_demo_data: false });
    const hidden = await expectStatus(owner, 'owner', 'GET', '/sites?limit=200', 200);
    record(
      'owner',
      'switch off: no demonstration site listed',
      false,
      (hidden.body?.data?.items ?? []).some((row) => String(row.id).startsWith('de000002-')),
    );
    const hiddenCost = await expectStatus(
      owner,
      'owner',
      'GET',
      '/technician-hour-cost?month=2026-09',
      200,
    );
    record(
      'owner',
      'switch off: the six demonstration field-crew expenses leave the hour cost',
      6,
      Number(cost.body?.data?.derivation?.field_crew_expense_count) -
        Number(hiddenCost.body?.data?.derivation?.field_crew_expense_count),
    );
    await expectStatus(owner, 'owner', 'PATCH', '/me/preferences', 200, {
      show_demo_data: original,
    });
    const shown = await expectStatus(owner, 'owner', 'GET', '/sites?limit=200', 200);
    record(
      'owner',
      `switch back to ${String(original)}: demonstration sites ${original ? 'listed' : 'hidden'}`,
      original,
      (shown.body?.data?.items ?? []).some((row) => String(row.id).startsWith('de000002-')),
    );
  }
  await expectStatus(tokens.customer, 'customer', 'PATCH', '/me/preferences', 403, {
    show_demo_data: false,
  });
}

// --- forbidden combinations, the data plane, and forged tokens ---------------
// Release gates, 2026-09-27, items 4 and 5. Every request here reads, or is
// refused before anything is written: nothing in this section changes Staging.
// The same combinations are proven exhaustively against a local database by
// tests/permissions/api-route-matrix.test.ts, rls-tenant-isolation.test.ts and
// direct-access-and-escalation.test.ts; this is the deployed system saying the
// same thing.
{
  // Refusals by role, on lists and summaries that are someone else's.
  await expectStatus(tokens.technician, 'technician', 'GET', '/expenses/totals', 403);
  await expectStatus(tokens.technician, 'technician', 'GET', '/audit-log', 403);
  await expectStatus(tokens.technician, 'technician', 'GET', '/quotes', 403);
  await expectStatus(tokens.office, 'office', 'GET', '/audit-log', 403);
  await expectStatus(tokens.office, 'office', 'GET', '/lead-imports', 403);
  await expectStatus(tokens.senior_technician, 'senior_technician', 'GET', '/audit-log', 403);
  for (const persona of ['customer', 'site_employee']) {
    for (const path of ['/employees', '/audit-log', '/expenses', '/quotes', '/search?q=ab']) {
      await expectStatus(tokens[persona], persona, 'GET', path, 403);
    }
  }

  // Another customer's site, named by id: refused, in the not-found wording.
  const foreignSite =
    staffSites.find(
      (site) =>
        !ownerSites.some((own) => own.id === site.id) &&
        !employeeSites.some((own) => own.id === site.id),
    )?.id ?? null;
  record('owner', 'a site of another customer, to name by id', true, foreignSite !== null);
  if (foreignSite !== null) {
    for (const persona of ['customer', 'site_employee']) {
      await expectStatus(tokens[persona], persona, 'GET', `/sites/${foreignSite}`, 403);
      await expectStatus(tokens[persona], persona, 'GET', `/sites/${foreignSite}/charges`, 403);
      await expectStatus(tokens[persona], persona, 'GET', `/tickets?site_id=${foreignSite}`, 403);
    }
  }

  // The data plane: PostgREST with each identity, the way a browser could ask.
  async function rest(token, path) {
    const headers = { apikey: ANON_KEY, Accept: 'application/json' };
    if (token !== null) headers['Authorization'] = `Bearer ${token}`;
    const response = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, { headers });
    let parsed = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
    return { status: response.status, body: parsed };
  }
  // Only their own customer's sites, and for a site employee only their access
  // list — read against the customer id /me reports, not against a page of
  // the API's list, so a long list or a closed branch cannot make it lie.
  for (const [persona, listed] of [
    ['customer', ownerSites],
    ['site_employee', employeeSites],
  ]) {
    const customerId = (await api(tokens[persona], 'GET', '/me')).body?.data?.customer_id ?? null;
    const call = await rest(tokens[persona], 'sites?select=id,customer_id');
    const rowsSeen = Array.isArray(call.body) ? call.body : null;
    const listedIds = new Set(listed.map((site) => String(site.id)));
    record(
      persona,
      'PostgREST sites: only their own customer’s',
      true,
      customerId !== null &&
        rowsSeen !== null &&
        rowsSeen.length > 0 &&
        rowsSeen.every((row) => String(row.customer_id) === String(customerId)),
      `(status ${String(call.status)}, ${String(rowsSeen?.length ?? 0)} rows)`,
    );
    if (persona === 'site_employee') {
      record(
        persona,
        'PostgREST sites: nothing outside the access list the API reports',
        true,
        rowsSeen !== null && rowsSeen.every((row) => listedIds.has(String(row.id))),
      );
    }
  }
  const ownSiteIds = new Set(ownerSites.map((site) => String(site.id)));
  const restCharges = await rest(tokens.customer, 'charges?select=id,site_id&limit=1000');
  record(
    'customer',
    'PostgREST charges: every row on one of their own sites',
    true,
    Array.isArray(restCharges.body) &&
      restCharges.body.every((row) => ownSiteIds.has(String(row.site_id))),
    `(${String(Array.isArray(restCharges.body) ? restCharges.body.length : restCharges.status)} rows)`,
  );
  for (const table of [
    'audit_log',
    'internal_notes',
    'expenses',
    'employees',
    'site_contract_terms',
  ]) {
    const call = await rest(tokens.customer, `${table}?select=id&limit=1`);
    record(
      'customer',
      `PostgREST ${table}: nothing`,
      true,
      (Array.isArray(call.body) && call.body.length === 0) || [401, 403].includes(call.status),
      `(status ${String(call.status)})`,
    );
  }
  for (const table of [
    'sites',
    'customers',
    'tickets',
    'charges',
    'customer_users',
    'sos_requests',
    'audit_log',
    'expenses',
    'quota_ledger_entries',
    'surcharge_applications',
    'site_contract_terms',
  ]) {
    const call = await rest(null, `${table}?select=id&limit=1`);
    record(
      'anon',
      `PostgREST ${table}: nothing`,
      true,
      (Array.isArray(call.body) && call.body.length === 0) || [401, 403].includes(call.status),
      `(status ${String(call.status)})`,
    );
  }

  // Forged tokens: a real technician token with its claims rewritten. The
  // signature no longer matches, so the Edge Function (Supabase Auth) and
  // PostgREST must both refuse it; `alg: none` carries no signature at all.
  const real = tokens.technician;
  if (typeof real === 'string' && real.split('.').length === 3) {
    const [header, payload, signature] = real.split('.');
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    const forged = {
      'role: service_role': `${header}.${encode({ ...claims, role: 'service_role' })}.${signature}`,
      'app_metadata role owner_admin': `${header}.${encode({
        ...claims,
        app_metadata: { ...(claims.app_metadata ?? {}), role: 'owner_admin' },
        user_metadata: { ...(claims.user_metadata ?? {}), role: 'owner_admin' },
      })}.${signature}`,
      'alg: none': `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ ...claims, role: 'service_role' })}.`,
      expired: `${header}.${encode({ ...claims, iat: now - 7200, exp: now - 3600 })}.${signature}`,
      'wrong issuer': `${header}.${encode({ ...claims, iss: 'https://attacker.example/auth/v1' })}.${signature}`,
      'wrong audience': `${header}.${encode({ ...claims, aud: 'service_role' })}.${signature}`,
    };
    for (const [label, token] of Object.entries(forged)) {
      const viaApi = await api(token, 'GET', '/me');
      record(
        'forged token',
        `${label}: API /me`,
        401,
        viaApi.status,
        viaApi.body?.error?.code ?? '',
      );
      const viaRest = await rest(token, 'charges?select=id&limit=1');
      record('forged token', `${label}: PostgREST charges`, 401, viaRest.status);
    }
  } else {
    record('forged token', 'a technician token to rewrite', 'present', 'absent');
  }

  // The data plane asks what the API asks (20260927495000): a token whose
  // session has ended reads nothing, and an account with a second factor reads
  // nothing at aal1. A second sign-in of the site employee is made and signed
  // out on purpose; the persona's own session above is untouched.
  try {
    const spare = await signIn('site_employee');
    const before = await rest(spare, 'sites?select=id');
    const logout = await fetch(`${SUPABASE_URL}/auth/v1/logout?scope=local`, {
      method: 'POST',
      headers: { apikey: ANON_KEY, Authorization: `Bearer ${spare}` },
    });
    record('site_employee', 'a spare session signs out', true, logout.ok, String(logout.status));
    const after = await rest(spare, 'sites?select=id');
    record(
      'site_employee',
      'PostgREST with a signed-out token: nothing (it read before)',
      'rows before, none after',
      `${Array.isArray(before.body) && before.body.length > 0 ? 'rows' : 'none'} before, ${
        (Array.isArray(after.body) && after.body.length === 0) || [401, 403].includes(after.status)
          ? 'none'
          : 'rows'
      } after`,
      `(status ${String(after.status)})`,
    );
    const viaApi = await api(spare, 'GET', '/me');
    record('site_employee', 'API with a signed-out token', 401, viaApi.status);
  } catch (error) {
    record('site_employee', 'a spare session to sign out', 'ok', String(error).slice(0, 80));
  }
  if (tokens.owner !== null) {
    const mfa = (await api(tokens.owner, 'GET', '/me/mfa')).body?.data ?? null;
    const ownerRows = await rest(tokens.owner, 'sites?select=id&limit=1');
    const reads = Array.isArray(ownerRows.body) && ownerRows.body.length > 0;
    record(
      'owner',
      'PostgREST at aal1 (password only): reads only if no second factor is enrolled',
      mfa?.enrolled === true ? 'none' : 'rows',
      reads ? 'rows' : 'none',
      `(enrolled ${String(mfa?.enrolled)}, assurance ${String(mfa?.assurance)})`,
    );
  }
}

// --- the photograph: upload, confirm, signed download, close ----------------
// On a site with a scheduled visit ahead, because a new ticket joins that visit
// and only then may it move to in_progress; and never on demonstration data,
// which the tickets this writes would clutter. On 2026-09-27 the first site
// in the list became a demonstration site with no visit ahead, and the ticket
// stayed open: five refusals that were the test's, not the product's.
const today = new Date().toISOString().slice(0, 10);
const upcoming =
  (await api(tokens.owner, 'GET', `/visits?from=${today}&limit=200`)).body?.data?.items ?? [];
const photoSite =
  upcoming.find(
    (visit) => visit.status === 'scheduled' && !String(visit.site_id).startsWith('de000002-'),
  )?.site_id ?? null;
record('owner', 'a real site with a visit ahead, for the photograph', true, photoSite !== null);
if (photoSite !== null) {
  const t = tokens.owner;
  const stamp = new Date().toISOString();
  // is_demo (round 2b item 10ז): the ticket is real work on a real site so it
  // can join a scheduled visit, but it is a test artifact, and the flag keeps
  // it behind the "הצג נתוני הדגמה" switch. Passing it changes nothing about
  // the site choice above.
  const created = await expectStatus(t, 'owner', 'POST', '/tickets', 201, {
    site_id: photoSite,
    title: `בדיקת קובץ ${stamp}`,
    priority: 'normal',
    is_demo: true,
  });
  const ticketId = created.body?.data?.id ?? null;

  if (ticketId !== null) {
    const requested = await expectStatus(
      t,
      'owner',
      'POST',
      `/tickets/${ticketId}/attachments`,
      201,
      {
        file_name: 'after.jpg',
        declared_mime_type: 'image/jpeg',
        file_size_bytes: JPEG_1X1.length,
        tag: 'after',
      },
    );
    const attachment = requested.body?.data ?? null;
    record('owner', 'upload url issued', true, typeof attachment?.upload_url === 'string');

    if (typeof attachment?.upload_url === 'string') {
      const put = await fetch(attachment.upload_url, {
        method: 'PUT',
        headers: { 'Content-Type': 'image/jpeg', 'x-upsert': 'false' },
        body: JPEG_1X1,
      });
      record('owner', 'PUT bytes to the signed upload url', true, put.ok, String(put.status));

      await expectStatus(
        t,
        'owner',
        'POST',
        `/tickets/${ticketId}/attachments/${attachment.id}/confirm`,
        200,
      );
      const link = await expectStatus(
        t,
        'owner',
        'GET',
        `/tickets/${ticketId}/attachments/${attachment.id}/url`,
        200,
      );
      const signed = link.body?.data?.url ?? null;
      if (typeof signed === 'string') {
        const download = await fetch(signed);
        const bytes = Buffer.from(await download.arrayBuffer());
        record(
          'owner',
          'signed download returns the same bytes',
          true,
          download.ok && bytes.equals(JPEG_1X1),
          String(download.status),
        );
      } else {
        record('owner', 'signed download url present', true, false);
      }
    }

    // The rule in the positive direction: with an after-photo, done is allowed.
    const current = (await api(t, 'GET', `/tickets/${ticketId}`)).body?.data ?? null;
    if (current?.status === 'open' || current?.status === 'assigned_to_visit') {
      await expectStatus(t, 'owner', 'PATCH', `/tickets/${ticketId}/status`, 200, {
        status: 'in_progress',
      });
    }
    await expectStatus(t, 'owner', 'PATCH', `/tickets/${ticketId}/status`, 200, {
      status: 'done',
      note: 'סגירה עם תמונה — בדיקה אוטומטית',
    });
  }

  // And in the negative direction, on a second ticket with no photograph.
  const bare = await expectStatus(t, 'owner', 'POST', '/tickets', 201, {
    site_id: photoSite,
    title: `בדיקה ללא תמונה ${stamp}`,
    priority: 'normal',
    is_demo: true,
  });
  const bareId = bare.body?.data?.id ?? null;
  if (bareId !== null) {
    const current = (await api(t, 'GET', `/tickets/${bareId}`)).body?.data ?? null;
    if (current?.status === 'open' || current?.status === 'assigned_to_visit') {
      await expectStatus(t, 'owner', 'PATCH', `/tickets/${bareId}/status`, 200, {
        status: 'in_progress',
      });
    }
    await expectStatus(t, 'owner', 'PATCH', `/tickets/${bareId}/status`, 422, { status: 'done' });
    // Tidy up: a ticket in progress cannot be cancelled (STATE_MACHINES.md
    // section 1), so it is closed as incomplete, with the reason the rule asks.
    await expectStatus(t, 'owner', 'PATCH', `/tickets/${bareId}/status`, 200, {
      status: 'incomplete',
      incomplete_reason: 'בדיקה אוטומטית — נפתחה בלי תמונה כדי להוכיח את הסירוב',
    });
  }
}

// --- round 2b item 10ז: the test tickets become demonstration data ----------
// The Playwright specs run before this script in the same deploy job. The
// office slice opens its ticket on a demonstration site, where the inherit
// trigger tags it at birth; the portal spec signs in as a real customer on a
// real site, where nothing inherits — so its ticket, and whatever earlier
// runs left unmarked, is swept up here by the test-title pattern. The PATCH
// is one-way and a re-mark is a silent no-op on the server, so blindly
// re-marking last month's tickets costs nothing and writes no audit noise.
if (tokens.owner !== null) {
  const testTitle = /^(בדיקה אוטומטית |בדיקת קובץ |בדיקה ללא תמונה )/;
  const listed = await api(tokens.owner, 'GET', '/tickets?limit=200');
  const items = Array.isArray(listed.body?.data?.items) ? listed.body.data.items : null;
  if (items === null) {
    record('owner', 'list tickets for the demonstration-data sweep', 200, listed.status);
  } else {
    const candidates = items.filter((ticket) => testTitle.test(String(ticket.title)));
    let marked = 0;
    for (const ticket of candidates) {
      const response = await api(tokens.owner, 'PATCH', `/tickets/${ticket.id}/demo`, {
        is_demo: true,
      });
      if (response.status === 200) marked += 1;
    }
    record(
      'owner',
      'test tickets marked as demonstration data',
      candidates.length,
      marked,
      `(${String(candidates.length)} matched the test-title pattern)`,
    );
  }
}

const table = ['| who | what | expected | actual | ok |', '|---|---|---|---|---|', ...rows].join(
  '\n',
);
const verdict = failures === 0 ? 'all checks passed' : `${String(failures)} check(s) failed`;
print(`\nSTAGING ROLE SMOKE (${API})\n${table}\n\n${verdict}`);
writeReport('role-smoke', `${verdict}\n\n${table}`);
process.exit(failures === 0 ? 0 : 1);
