import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Pool, PoolClient } from 'pg';

import { createPool } from '../helpers/database.ts';
import { sessionClaimFor } from '../helpers/rls.ts';
import {
  addAfterPhoto,
  assignVisit,
  createCustomerUser,
  createSite,
  createSitePlan,
  createSosRequest,
  createTicket,
  createVisit,
} from '../helpers/factories.ts';
import { buildPermissionWorld } from '../helpers/permission-fixture.ts';
import type { PermissionWorld } from '../helpers/permission-fixture.ts';

/**
 * Tenant isolation in the database, table by table, both ways.
 *
 * Two customers, each with two branches, each branch with a row in every
 * table that holds a customer's data, and each customer with an account owner
 * and a site employee per branch. Then, for **every public table** the
 * catalogue lists — not a hand-picked few — every customer identity runs
 * SELECT, INSERT, UPDATE, DELETE and TRUNCATE as the `authenticated` role
 * with its own JWT claims, the way PostgREST would, against the other
 * customer's rows: A against B and B against A. A site employee is also run
 * against the other branch of their own customer, which is where the matrix
 * separates them ("scoped to the customer_user's own site_id access list").
 *
 * The rule is the brief's: every such statement returns zero rows or an
 * error, and afterwards the victim's rows are exactly as they were. A table
 * the catalogue lists and this file does not classify fails the first test,
 * so a new table cannot arrive without being held to it.
 *
 * Alongside: every public table has RLS enabled, no policy is written for
 * `anon` or PUBLIC, `anon` holds no privilege on any public relation,
 * `authenticated` holds nothing but SELECT, and no SECURITY DEFINER function
 * is executable by `anon` (20260927410000_client_roles_least_privilege.sql;
 * the test database reproduces the platform's default privileges, see
 * tests/fixtures/supabase-bootstrap.sql).
 */

let pool: Pool;
let world: PermissionWorld;

interface Branch {
  label: string;
  customerId: string;
  siteId: string;
  siteEmployee: { authUserId: string; customerUserId: string };
}

interface Customer {
  label: 'A' | 'B';
  customerId: string;
  owner: { authUserId: string; customerUserId: string };
  branches: [Branch, Branch];
}

let customers: { A: Customer; B: Customer };

/**
 * How a table's rows belong to a customer.
 *
 * `site`: an SQL expression over the row (alias `x`) giving its site; the
 * branch-level separation applies. `customer`: an expression giving its
 * customer; the row belongs to the organisation, not to a branch. `none`:
 * the table holds no customer's data, and no customer may read any of it.
 */
type Ownership =
  | { kind: 'site'; site: string }
  | { kind: 'customer'; customer: string }
  | { kind: 'none'; why: string };

const via = (table: string, key: string) =>
  `(select p.site_id from public.${table} p where p.id = x.${key})`;

const TABLES: Readonly<Record<string, Ownership>> = {
  sites: { kind: 'site', site: 'x.id' },
  customers: { kind: 'customer', customer: 'x.id' },
  customer_users: { kind: 'customer', customer: 'x.customer_id' },
  customer_user_site_access: { kind: 'site', site: 'x.site_id' },
  site_plans: { kind: 'site', site: 'x.site_id' },
  recurring_visit_patterns: { kind: 'site', site: via('site_plans', 'site_plan_id') },
  visits: { kind: 'site', site: 'x.site_id' },
  visit_assignments: { kind: 'site', site: via('visits', 'visit_id') },
  visit_checklist_instances: { kind: 'site', site: via('visits', 'visit_id') },
  // Round 2a item 8a: a customer's confirmation or change request, on the visit's own site.
  visit_customer_responses: { kind: 'site', site: 'x.site_id' },
  // Round 2b item 8: the office's "handled" mark on a change request. The
  // customer reads it (the portal shows the request was handled).
  visit_change_request_resolutions: { kind: 'site', site: 'x.site_id' },
  waitlist_entries: { kind: 'site', site: 'x.site_id' },
  tickets: { kind: 'site', site: 'x.site_id' },
  ticket_attachments: { kind: 'site', site: via('tickets', 'ticket_id') },
  ticket_status_history: { kind: 'site', site: via('tickets', 'ticket_id') },
  sos_requests: { kind: 'site', site: 'x.site_id' },
  sos_escalation_log: { kind: 'site', site: via('sos_requests', 'sos_request_id') },
  // The treatment stage (finding 4, 2026-10-01): denormalised site_id.
  sos_treatments: { kind: 'site', site: 'x.site_id' },
  time_overages: { kind: 'site', site: 'x.site_id' },
  overage_approvals: { kind: 'site', site: via('time_overages', 'time_overage_id') },
  quotes: { kind: 'site', site: 'x.site_id' },
  charges: { kind: 'site', site: 'x.site_id' },
  payments: { kind: 'site', site: via('charges', 'charge_id') },
  credit_notes: { kind: 'site', site: 'x.site_id' },
  internal_notes: { kind: 'site', site: 'x.site_id' },
  // Round 2d part 2: the preventive-maintenance plan and its marks. Staff
  // read through auth_can_read_site; no customer role reads either.
  site_maintenance_plan_rows: { kind: 'site', site: 'x.site_id' },
  visit_maintenance_completions: { kind: 'site', site: 'x.site_id' },
  assets: { kind: 'site', site: 'x.site_id' },
  site_contract_terms: { kind: 'site', site: 'x.site_id' },
  customer_payment_terms: { kind: 'customer', customer: 'x.customer_id' },
  quota_ledger_entries: { kind: 'site', site: 'x.site_id' },
  surcharge_applications: { kind: 'site', site: 'x.site_id' },
  audit_log: { kind: 'site', site: 'x.site_id' },
  business_events: { kind: 'site', site: 'x.site_id' },
  expenses: { kind: 'site', site: 'x.site_id' },
  expenses_effective: { kind: 'site', site: 'x.site_id' },
  notification_deliveries: {
    kind: 'customer',
    customer:
      '(select cu.customer_id from public.customer_users cu where cu.id = x.recipient_customer_user_id)',
  },
  device_tokens: {
    kind: 'customer',
    customer:
      '(select cu.customer_id from public.customer_users cu where cu.id = x.owner_customer_user_id)',
  },
  idempotency_keys: {
    kind: 'customer',
    customer: `(select cu.customer_id from public.customer_users cu
                 where x.actor_type = 'customer_user' and cu.id = x.actor_id)`,
  },
  employees: { kind: 'none', why: 'Argaman staff' },
  plan_templates: { kind: 'none', why: 'the price list, read by staff only' },
  maintenance_checklist_templates: { kind: 'none', why: 'staff configuration' },
  maintenance_rate_tiers: { kind: 'none', why: 'the maintenance catalogue' },
  maintenance_catalog_items: { kind: 'none', why: 'the maintenance catalogue' },
  maintenance_surcharges: { kind: 'none', why: 'the maintenance catalogue' },
  sos_trigger_reasons: { kind: 'none', why: 'the maintenance catalogue' },
  expense_categories: { kind: 'none', why: 'Argaman’s own books' },
  excel_import_batches: { kind: 'none', why: 'Argaman’s own books' },
  technician_hour_cost_overrides: { kind: 'none', why: 'Argaman’s own books' },
  employee_salaries: { kind: 'none', why: 'Argaman’s own books (finding 19); owner-only in RLS' },
  employee_salary_benefits: {
    kind: 'none',
    why: 'Argaman’s own books (finding 19); owner-only in RLS',
  },
  leads: { kind: 'none', why: 'pre-sales CRM; never a customer’s record' },
  lead_activities: { kind: 'none', why: 'pre-sales CRM' },
  lead_import_runs: { kind: 'none', why: 'pre-sales CRM' },
  offline_reconciliation_items: { kind: 'none', why: 'the office queue of staff offline work' },
  job_runs: { kind: 'none', why: 'server machinery' },
  rate_limit_counters: { kind: 'none', why: 'server machinery' },
  mfa_recovery_codes: {
    kind: 'none',
    why: 'hashed second-factor recovery codes of management; server-only (20260927430000)',
  },
  notification_sink: {
    kind: 'none',
    why: 'what would have been sent, kept from real people; server-only (20260927490000)',
  },
  ops_failed_job_runs: { kind: 'none', why: 'operations view' },
  ops_undeliverable_notifications: { kind: 'none', why: 'operations view' },
};

/** Tables where the account owner reads their own rows: the positive control. */
const OWNER_READS_OWN = [
  'charges',
  'customer_user_site_access',
  'customer_users',
  'customers',
  'notification_deliveries',
  'overage_approvals',
  'payments',
  // DECISIONS.md section 40: the month's quota and the surcharges put to them.
  'quota_ledger_entries',
  'site_plans',
  'sites',
  'sos_requests',
  'surcharge_applications',
  'ticket_attachments',
  'tickets',
  'time_overages',
  // Round 2b item 8: the portal shows the customer their request was handled.
  'visit_change_request_resolutions',
  'visit_customer_responses',
  'visits',
].sort();

async function one(sql: string, params: unknown[] = []): Promise<string> {
  const result = await pool.query<{ id: string }>(sql, params);
  return result.rows[0]!.id;
}

/** A row in every table that holds a branch's data. */
async function fillBranch(
  siteId: string,
  customerId: string,
  users: { customerUserId: string }[],
  staff: { owner: string; technician: string; surchargeId: string; templateId: string },
): Promise<void> {
  const current = await pool.query<{ id: string }>(
    `select id from public.site_plans where site_id = $1 and valid_to is null`,
    [siteId],
  );
  const planId = current.rows[0]?.id ?? (await createSitePlan(pool, siteId, staff.owner));
  await pool.query(
    `insert into public.recurring_visit_patterns
       (site_plan_id, frequency, day_of_week, start_time_local, duration_minutes, anchor_date)
     values ($1, 'weekly', 1, '09:00', 180, '2026-03-01')`,
    [planId],
  );
  const visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-04-01' });
  await assignVisit(pool, visitId, staff.technician);
  await pool.query(
    `insert into public.visit_customer_responses (visit_id, site_id, customer_user_id, action)
     values ($1, $2, $3, 'confirm')`,
    [visitId, siteId, users[0]!.customerUserId],
  );
  await pool.query(
    `insert into public.visit_change_request_resolutions
       (visit_id, site_id, resolved_by_employee_id, resolution_note)
     values ($1, $2, $3, 'טופל בבדיקה')`,
    [visitId, siteId, staff.owner],
  );
  await pool.query(
    `insert into public.visit_checklist_instances (visit_id, template_id) values ($1, $2)`,
    [visitId, staff.templateId],
  );
  await pool.query(
    `insert into public.waitlist_entries (site_id, original_visit_id) values ($1, $2)`,
    [siteId, visitId],
  );
  // Round 2d part 2: a preventive-maintenance plan row and a mark on it.
  const planRowId = await one(
    `insert into public.site_maintenance_plan_rows
       (site_id, equipment_label, quantity, frequency_months, anchor_date,
        created_by_employee_id)
     values ($1, 'מקררים', 4, 3, '2026-03-01', $2) returning id`,
    [siteId, staff.owner],
  );
  await pool.query(
    `insert into public.visit_maintenance_completions
       (plan_row_id, visit_id, site_id, due_date, completed_by_employee_id)
     values ($1, $2, $3, '2026-03-01', $4)`,
    [planRowId, visitId, siteId, staff.technician],
  );
  await pool.query(
    `insert into public.quota_ledger_entries
       (site_id, visit_id, period_start, actual_start_at, actual_end_at, minutes)
     values ($1, $2, '2026-04-01', '2026-04-01T06:00:00Z', '2026-04-01T07:00:00Z', 60)`,
    [siteId, visitId],
  );

  const ticketId = await createTicket(pool, siteId, {
    visitId,
    status: 'assigned_to_visit',
    createdByCustomerUserId: users[0]!.customerUserId,
  });
  await addAfterPhoto(pool, ticketId, staff.technician);
  await pool.query(
    `insert into public.ticket_status_history
       (ticket_id, from_status, to_status, changed_by_type, changed_by_employee_id)
     values ($1, 'open', 'assigned_to_visit', 'employee', $2)`,
    [ticketId, staff.owner],
  );

  const sosId = await createSosRequest(pool, siteId, staff.technician, {
    createdByCustomerUserId: users[0]!.customerUserId,
  });
  await pool.query(
    `insert into public.sos_escalation_log (sos_request_id, event_type, new_state)
     values ($1, 'created', 'open')`,
    [sosId],
  );
  // The treatment stage (finding 4, 2026-10-01): documented on this branch's
  // own call, so the isolation matrix exercises the denormalised site_id.
  await pool.query(
    `insert into public.sos_treatments
       (sos_request_id, site_id, treated_by_employee_id, completed, note)
     values ($1, $2, $3, true, 'הוחלף מדחס')`,
    [sosId, siteId, staff.technician],
  );

  const overageId = await one(
    `insert into public.time_overages
       (visit_id, site_id, estimated_extra_minutes, estimated_extra_cost, reason,
        created_by_employee_id)
     values ($1, $2, 40, 250, 'בדיקה', $3) returning id`,
    [visitId, siteId, staff.technician],
  );
  await pool.query(
    `insert into public.overage_approvals
       (time_overage_id, approval_channel, approved_by_employee_id, decision,
        rate_at_time_of_approval)
     values ($1, 'manual_by_staff', $2, 'approved', 250)`,
    [overageId, staff.owner],
  );
  await pool.query(
    `insert into public.quotes (site_id, source, description, is_standard, created_by_employee_id)
     values ($1, 'customer_requested', 'בדיקה', true, $2)`,
    [siteId, staff.owner],
  );
  const chargeId = await one(
    `insert into public.charges (site_id, charge_type, source_id, amount, vat_amount,
                                 plan_snapshot, billing_period_start, billing_period_end)
     values ($1, 'plan_monthly', $2, 1000, 180, '{"monthly_price": "1000.00"}'::jsonb,
             '2026-04-01', '2026-04-30') returning id`,
    [siteId, planId],
  );
  await pool.query(
    `insert into public.payments (charge_id, amount, method, recorded_by_employee_id)
     values ($1, 1180, 'bank_transfer', $2)`,
    [chargeId, staff.owner],
  );
  await pool.query(
    `insert into public.credit_notes (site_id, related_charge_id, amount, reason,
                                      issued_by_employee_id)
     values ($1, $2, 50, 'בדיקה', $3)`,
    [siteId, chargeId, staff.owner],
  );
  await pool.query(
    `insert into public.internal_notes (site_id, body, created_by_employee_id)
     values ($1, 'הערה פנימית', $2)`,
    [siteId, staff.owner],
  );
  await pool.query(`insert into public.assets (site_id, name) values ($1, 'דוד')`, [siteId]);
  await pool.query(
    `insert into public.site_contract_terms (site_id, valid_from, created_by_employee_id)
     values ($1, '2026-01-01', $2)`,
    [siteId, staff.owner],
  );
  await pool.query(
    `insert into public.surcharge_applications
       (site_id, surcharge_id, ticket_id, name, amount, requested_by_employee_id)
     values ($1, $2, $3, 'תוספת', 50, $4)`,
    [siteId, staff.surchargeId, ticketId, staff.technician],
  );
  await pool.query(
    `insert into public.audit_log (action, entity_type, entity_id, site_id)
     values ('probe.tenant', 'sites', $1, $1)`,
    [siteId],
  );
  const eventId = await one(
    `insert into public.business_events (event_type, related_entity_type, related_entity_id, site_id)
     values ('probe_tenant', 'sites', $1, $1) returning id`,
    [siteId],
  );
  const categoryId = await one(
    `insert into public.expense_categories (name) values ($1) returning id`,
    [`חומרים ${siteId.slice(0, 8)}`],
  );
  await pool.query(
    `insert into public.expenses
       (category_id, date, amount, recorded_by_employee_id, cost_class, customer_id, site_id)
     values ($1, '2026-04-02', 90, $2, 'direct', $3, $4)`,
    [categoryId, staff.owner, customerId, siteId],
  );

  for (const user of users) {
    await pool.query(
      `insert into public.notification_deliveries
         (business_event_id, recipient_type, recipient_customer_user_id, channel, title, body)
       values ($1, 'customer_user', $2, 'in_app', 'בדיקה', 'בדיקה')`,
      [eventId, user.customerUserId],
    );
    await pool.query(
      `insert into public.device_tokens (owner_type, owner_customer_user_id, platform, token)
       values ('customer_user', $1, 'ios', $2)
       on conflict do nothing`,
      [user.customerUserId, `tenant-probe-${user.customerUserId}`],
    );
    await pool.query(
      `insert into public.idempotency_keys
         (key, actor_type, actor_id, endpoint, request_fingerprint, expires_at)
       values (gen_random_uuid(), 'customer_user', $1, $2, 'fingerprint', now() + interval '1 day')`,
      [user.customerUserId, `POST /probe/${siteId}`],
    );
  }
}

beforeAll(async () => {
  pool = createPool(inject('databaseUrl'));
  world = await buildPermissionWorld(pool);

  const owner = world.employees.owner_admin.employeeId;
  const technician = world.employees.technician.employeeId;
  const surchargeId = await one(
    `insert into public.maintenance_surcharges (name, amount) values ('תוספת בדיקה', 80) returning id`,
  );
  const staff = { owner, technician, surchargeId, templateId: world.tenantA.checklistTemplateId };

  const customerOf = async (
    label: 'A' | 'B',
    fixture: PermissionWorld['tenantA'],
  ): Promise<Customer> => {
    const site2Id = await createSite(pool, fixture.customerId, `Branch ${label}2`);
    const siteEmployee2 = await createCustomerUser(pool, fixture.customerId, 'site_employee', {
      siteIds: [site2Id],
      fullName: `Site employee ${label}2`,
    });
    const branches: [Branch, Branch] = [
      {
        label: `${label}1`,
        customerId: fixture.customerId,
        siteId: fixture.siteId,
        siteEmployee: fixture.siteEmployee,
      },
      {
        label: `${label}2`,
        customerId: fixture.customerId,
        siteId: site2Id,
        siteEmployee: siteEmployee2,
      },
    ];
    for (const branch of branches) {
      await fillBranch(
        branch.siteId,
        fixture.customerId,
        [fixture.accountOwner, branch.siteEmployee],
        staff,
      );
    }
    // Per customer, not per branch: a second insert here (one per branch)
    // would violate customer_payment_terms_no_overlapping_versions.
    await pool.query(
      `insert into public.customer_payment_terms
         (customer_id, billing_method, due_days_after_charge, valid_from, created_by_employee_id)
       values ($1, 'per_charge', 30, '2026-01-01', $2)`,
      [fixture.customerId, staff.owner],
    );
    return { label, customerId: fixture.customerId, owner: fixture.accountOwner, branches };
  };

  customers = {
    A: await customerOf('A', world.tenantA),
    B: await customerOf('B', world.tenantB),
  };
}, 240_000);

afterAll(async () => {
  await pool.end();
});

// ---------------------------------------------------------------------------
// Running statements as a client.
// ---------------------------------------------------------------------------

interface Identity {
  name: string;
  authUserId: string | null;
  role: 'authenticated' | 'anon';
}

async function asClient<T>(
  identity: Identity,
  run: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('begin');
    // A signed-in identity holds a live session, as a real token does
    // (tests/helpers/rls.ts): the attacks below are about the tenant, not
    // about a signed-out token, which reads nothing anyway.
    const sessionId =
      identity.authUserId === null
        ? null
        : await sessionClaimFor(client, identity.authUserId, 'live', 'aal1');
    await client.query(`set local role ${identity.role}`);
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [
      identity.authUserId === null
        ? ''
        : JSON.stringify({
            sub: identity.authUserId,
            role: identity.role,
            aal: 'aal1',
            session_id: sessionId,
          }),
    ]);
    return await run(client);
  } finally {
    await client.query('rollback').catch(() => undefined);
    client.release();
  }
}

function sqlState(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: string }).code)
    : 'unknown';
}

async function relationKind(table: string): Promise<'table' | 'view'> {
  const { rows } = await pool.query<{ relkind: string }>(
    `select c.relkind from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname = $1`,
    [table],
  );
  return rows[0]?.relkind === 'v' ? 'view' : 'table';
}

async function firstColumn(table: string): Promise<string> {
  const { rows } = await pool.query<{ column_name: string }>(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = $1
      order by (column_name = 'id') desc, ordinal_position limit 1`,
    [table],
  );
  return rows[0]!.column_name;
}

/** The predicate that picks the victim's rows, over alias `x`. */
function victimPredicate(ownership: Ownership): string {
  switch (ownership.kind) {
    case 'site':
      return `${ownership.site} = any($1::uuid[])`;
    case 'customer':
      return `${ownership.customer} = any($1::uuid[])`;
    case 'none':
      return 'true';
  }
}

/** Only a predicate that names the victims takes them as a parameter. */
function paramsFor(predicate: string, ids: string[]): unknown[] {
  return predicate.includes('$1') ? [ids] : [];
}

async function victimFingerprint(table: string, predicate: string, ids: string[]) {
  const { rows } = await pool.query<{ n: number; h: string | null }>(
    `select count(*)::int as n, md5(string_agg(x::text, '|' order by x::text)) as h
       from public.${table} x where ${predicate}`,
    paramsFor(predicate, ids),
  );
  return rows[0]!;
}

/**
 * Every statement a client could send at the victim's rows. Returns the ones
 * that did something: a row read, written or removed, or a TRUNCATE accepted.
 */
async function attack(
  identity: Identity,
  table: string,
  predicate: string,
  ids: string[],
): Promise<string[]> {
  const breaches: string[] = [];
  const kind = await relationKind(table);
  const column = await firstColumn(table);
  const { rows: samples } = await pool.query<{ row: Record<string, unknown> }>(
    `select to_jsonb(x) as row from public.${table} x where ${predicate} limit 1`,
    paramsFor(predicate, ids),
  );
  const sample = samples[0]?.row;

  const statements: { verb: string; sql: string; params: unknown[] }[] = [
    {
      verb: 'select',
      sql: `select 1 from public.${table} x where ${predicate}`,
      params: paramsFor(predicate, ids),
    },
    {
      verb: 'update',
      sql: `update public.${table} x set ${column} = x.${column} where ${predicate} returning 1`,
      params: paramsFor(predicate, ids),
    },
    {
      verb: 'delete',
      sql: `delete from public.${table} x where ${predicate} returning 1`,
      params: paramsFor(predicate, ids),
    },
    { verb: 'truncate', sql: `truncate public.${table}`, params: [] },
  ];
  if (sample !== undefined) {
    statements.push({
      verb: 'insert',
      sql: `insert into public.${table} select * from jsonb_populate_record(null::public.${table}, $1::jsonb) returning 1`,
      params: [JSON.stringify(sample)],
    });
  }

  for (const statement of statements) {
    const outcome = await asClient(identity, async (client) => {
      try {
        const result = await client.query(statement.sql, statement.params);
        return statement.verb === 'truncate' ? 'accepted' : `${String(result.rowCount ?? 0)} rows`;
      } catch (error) {
        return `error ${sqlState(error)}`;
      }
    });
    // Zero rows, or an error, as the brief puts it. One exception: TRUNCATE on
    // a table must be refused for want of the privilege (42501). It ignores
    // row-level security, so a TRUNCATE that failed only because a foreign key
    // happened to point at the table was still a privilege nobody should hold.
    const refused =
      outcome === '0 rows' ||
      outcome === 'error 42501' ||
      (outcome.startsWith('error') && (statement.verb !== 'truncate' || kind === 'view'));
    if (!refused) breaches.push(`${identity.name} ${statement.verb} ${table}: ${outcome}`);
  }
  return breaches;
}

function customerIdentities(): { identity: Identity; customer: Customer; branch: Branch | null }[] {
  const out: { identity: Identity; customer: Customer; branch: Branch | null }[] = [];
  for (const customer of [customers.A, customers.B]) {
    out.push({
      identity: {
        name: `account owner ${customer.label}`,
        authUserId: customer.owner.authUserId,
        role: 'authenticated',
      },
      customer,
      branch: null,
    });
    for (const branch of customer.branches) {
      out.push({
        identity: {
          name: `site employee ${branch.label}`,
          authUserId: branch.siteEmployee.authUserId,
          role: 'authenticated',
        },
        customer,
        branch,
      });
    }
  }
  return out;
}

const ANONYMOUS: Identity[] = [
  { name: 'anon', authUserId: null, role: 'anon' },
  { name: 'authenticated without identity', authUserId: null, role: 'authenticated' },
];

// ---------------------------------------------------------------------------
// The catalogue.
// ---------------------------------------------------------------------------

describe('the catalogue', () => {
  it('classifies every public table and view, and nothing that is not one', async () => {
    const { rows } = await pool.query<{ relname: string }>(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm') order by c.relname`,
    );
    const listed = rows.map((row) => row.relname);
    expect(listed.filter((table) => !(table in TABLES))).toEqual([]);
    expect(Object.keys(TABLES).filter((table) => !listed.includes(table))).toEqual([]);
  });

  it('has row-level security on every public table', async () => {
    const { rows } = await pool.query<{ relname: string }>(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity`,
    );
    expect(rows.map((row) => row.relname)).toEqual([]);
  });

  it('writes no policy for anon or PUBLIC, and no permissive policy that is not a read', async () => {
    const { rows } = await pool.query<{
      tablename: string;
      policyname: string;
      roles: string;
      cmd: string;
    }>(
      `select tablename, policyname, roles::text as roles, cmd from pg_policies
      -- A restrictive policy only ever narrows (20260927495000's live-session rule
      -- is one, for all commands); a permissive one other than a read would widen.
        where schemaname = 'public'
          and (roles && array['anon', 'public']::name[]
               or (cmd <> 'SELECT' and permissive = 'PERMISSIVE'))`,
    );
    expect(rows).toEqual([]);
  });

  it('gives anon no privilege on any public relation', async () => {
    const privileges = [
      'SELECT',
      'INSERT',
      'UPDATE',
      'DELETE',
      'TRUNCATE',
      'REFERENCES',
      'TRIGGER',
    ];
    const { rows } = await pool.query<{ relname: string; privilege: string }>(
      `select c.relname, p.privilege
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         cross join unnest($1::text[]) as p(privilege)
        where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
          and has_table_privilege('anon', c.oid, p.privilege)
        order by 1, 2`,
      [privileges],
    );
    expect(rows.map((row) => `${row.relname}:${row.privilege}`)).toEqual([]);
  });

  it('gives authenticated nothing but SELECT on any public relation', async () => {
    const privileges = ['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
    const { rows } = await pool.query<{ relname: string; privilege: string }>(
      `select c.relname, p.privilege
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         cross join unnest($1::text[]) as p(privilege)
        where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm')
          and has_table_privilege('authenticated', c.oid, p.privilege)
        order by 1, 2`,
      [privileges],
    );
    expect(rows.map((row) => `${row.relname}:${row.privilege}`)).toEqual([]);
  });

  it('lets anon execute no SECURITY DEFINER function, and pins the search path of each', async () => {
    const { rows } = await pool.query<{ proname: string; anon: boolean; pinned: boolean }>(
      `select p.proname,
              has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
              coalesce(array_to_string(p.proconfig, ',') like '%search_path=%', false) as pinned
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.prosecdef
        order by 1`,
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((row) => row.anon).map((row) => row.proname)).toEqual([]);
    expect(rows.filter((row) => !row.pinned).map((row) => row.proname)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The world is what it claims to be.
// ---------------------------------------------------------------------------

describe('the world', () => {
  it('holds rows of both customers and of both branches in every tenant table', async () => {
    const empty: string[] = [];
    for (const [table, ownership] of Object.entries(TABLES)) {
      if (ownership.kind === 'none') continue;
      const targets =
        ownership.kind === 'site'
          ? [customers.A, customers.B].flatMap((customer) =>
              customer.branches.map((branch) => ({ name: branch.label, ids: [branch.siteId] })),
            )
          : [customers.A, customers.B].map((customer) => ({
              name: customer.label,
              ids: [customer.customerId],
            }));
      for (const target of targets) {
        const { n } = await victimFingerprint(table, victimPredicate(ownership), target.ids);
        if (n === 0) empty.push(`${table} (${target.name})`);
      }
    }
    expect(empty).toEqual([]);
  });

  it('lets each account owner read their own rows where the matrix says so (the positive control)', async () => {
    for (const customer of [customers.A, customers.B]) {
      const reads: string[] = [];
      for (const [table, ownership] of Object.entries(TABLES)) {
        if (ownership.kind === 'none') continue;
        const ids =
          ownership.kind === 'site'
            ? customer.branches.map((branch) => branch.siteId)
            : [customer.customerId];
        const seen = await asClient(
          { name: 'owner', authUserId: customer.owner.authUserId, role: 'authenticated' },
          async (client) => {
            try {
              const result = await client.query(
                `select 1 from public.${table} x where ${victimPredicate(ownership)}`,
                [ids],
              );
              return result.rowCount ?? 0;
            } catch {
              return 0;
            }
          },
        );
        if (seen > 0) reads.push(table);
      }
      expect(reads.sort(), `account owner ${customer.label}`).toEqual(OWNER_READS_OWN);
    }
  });
});

// ---------------------------------------------------------------------------
// The attacks.
// ---------------------------------------------------------------------------

describe('every table, every customer identity, against the other customer', () => {
  for (const [table, ownership] of Object.entries(TABLES)) {
    it(`${table} (${ownership.kind === 'none' ? `no customer data: ${ownership.why}` : `per ${ownership.kind}`})`, async () => {
      const breaches: string[] = [];
      const predicate = victimPredicate(ownership);

      for (const { identity, customer, branch } of customerIdentities()) {
        const other = customer.label === 'A' ? customers.B : customers.A;
        const victims: { name: string; ids: string[] }[] = [];
        if (ownership.kind === 'none') {
          victims.push({ name: 'the whole table', ids: [] });
        } else if (ownership.kind === 'site') {
          victims.push({ name: other.label, ids: other.branches.map((b) => b.siteId) });
          if (branch !== null) {
            // The matrix scopes a site employee to their access list: the
            // other branch of their own customer is as closed as another customer.
            const sibling = customer.branches.find((b) => b !== branch)!;
            victims.push({ name: sibling.label, ids: [sibling.siteId] });
          }
        } else {
          victims.push({ name: other.label, ids: [other.customerId] });
        }

        for (const victim of victims) {
          const before = await victimFingerprint(table, predicate, victim.ids);
          const found = await attack(identity, table, predicate, victim.ids);
          breaches.push(...found.map((line) => `${line} (victim ${victim.name})`));
          const after = await victimFingerprint(table, predicate, victim.ids);
          if (before.n !== after.n || before.h !== after.h) {
            breaches.push(`${identity.name} changed ${table} rows of ${victim.name}`);
          }
        }
      }

      for (const identity of ANONYMOUS) {
        breaches.push(...(await attack(identity, table, 'true', [])));
      }

      expect(breaches).toEqual([]);
    });
  }
});
