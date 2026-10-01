import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createPool } from '../helpers/database.ts';
import {
  CHARGE_STATUSES,
  CHARGE_TYPES,
  EMPLOYEE_ROLES,
  EXPENSE_COST_CLASSES,
  EXPENSE_FIXED_KINDS,
  OFFLINE_RECONCILIATION_STATUSES,
  OVERAGE_STATUSES,
  SOS_STATUSES,
  TICKET_STATUSES,
  VISIT_STATUSES,
} from '@argaman/shared-types';

/**
 * Proves the migrations produce the schema ERD.md specifies, against a real
 * PostgreSQL with every migration applied from zero.
 *
 * The point is not to restate the DDL. It is to catch the failures that matter
 * later: an enum that drifts from its TypeScript twin, a money column that
 * became a float, a constraint quietly dropped because it was easier to check
 * in the client.
 */
let pool: Pool;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
});

afterAll(async () => {
  await pool.end();
});

async function enumValues(typeName: string): Promise<string[]> {
  const { rows } = await pool.query<{ value: string }>(
    `select e.enumlabel as value
       from pg_enum e
       join pg_type t on t.oid = e.enumtypid
       join pg_namespace n on n.oid = t.typnamespace
      where n.nspname = 'public' and t.typname = $1
      order by e.enumsortorder`,
    [typeName],
  );
  return rows.map((row) => row.value);
}

async function tableExists(table: string): Promise<boolean> {
  const { rows } = await pool.query<{ exists: boolean }>(
    `select exists (
       select 1 from information_schema.tables
        where table_schema = 'public' and table_name = $1
     ) as exists`,
    [table],
  );
  return rows[0]?.exists ?? false;
}

async function columnType(
  table: string,
  column: string,
): Promise<{
  data_type: string;
  numeric_precision: number | null;
  numeric_scale: number | null;
} | null> {
  const { rows } = await pool.query<{
    data_type: string;
    numeric_precision: number | null;
    numeric_scale: number | null;
  }>(
    `select data_type, numeric_precision, numeric_scale
       from information_schema.columns
      where table_schema = 'public' and table_name = $1 and column_name = $2`,
    [table, column],
  );
  return rows[0] ?? null;
}

describe('schema — tables from ERD.md', () => {
  const EXPECTED_TABLES = [
    'customers',
    'sites',
    'customer_users',
    'customer_user_site_access',
    'employees',
    'plan_templates',
    'site_plans',
    'recurring_visit_patterns',
    'visits',
    'visit_assignments',
    'waitlist_entries',
    'tickets',
    'ticket_attachments',
    'ticket_status_history',
    'sos_requests',
    'sos_escalation_log',
    'sos_treatments',
    'time_overages',
    'overage_approvals',
    'quotes',
    'charges',
    'payments',
    'credit_notes',
    'expenses',
    'expense_categories',
    // Salaries (finding 19, 2026-10-01): records and benefit lines, owner-only.
    'employee_salaries',
    'employee_salary_benefits',
    'excel_import_batches',
    'lead_import_runs',
    'maintenance_checklist_templates',
    'visit_checklist_instances',
    // Round 2d part 2: the preventive-maintenance plan and its marks.
    'site_maintenance_plan_rows',
    'visit_maintenance_completions',
    'assets',
    'business_events',
    'notification_deliveries',
    'internal_notes',
    'audit_log',
    'idempotency_keys',
    'offline_reconciliation_items',
  ];

  it.each(EXPECTED_TABLES)('creates %s', async (table) => {
    expect(await tableExists(table)).toBe(true);
  });
});

describe('schema — extensions', () => {
  it('keeps the extensions the schema needs out of public (low finding 3)', async () => {
    const { rows } = await pool.query<{ extname: string; schema: string }>(
      `select e.extname, n.nspname as schema
         from pg_extension e join pg_namespace n on n.oid = e.extnamespace
        where e.extname in ('btree_gist', 'pgcrypto')
        order by e.extname`,
    );
    expect(rows).toEqual([
      { extname: 'btree_gist', schema: 'extensions' },
      { extname: 'pgcrypto', schema: 'extensions' },
    ]);
  });

  it('still refuses overlapping plan versions after btree_gist moved', async () => {
    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from pg_constraint
        where conrelid = 'public.site_plans'::regclass and contype = 'x'`,
    );
    expect(rows[0]!.n).toBeGreaterThan(0);
  });
});

describe('schema — enums match their TypeScript twins', () => {
  const PAIRS: readonly [string, readonly string[]][] = [
    ['ticket_status', TICKET_STATUSES],
    ['visit_status', VISIT_STATUSES],
    ['sos_status', SOS_STATUSES],
    ['overage_status', OVERAGE_STATUSES],
    ['charge_status', CHARGE_STATUSES],
    ['charge_type', CHARGE_TYPES],
    ['employee_role', EMPLOYEE_ROLES],
    ['offline_reconciliation_status', OFFLINE_RECONCILIATION_STATUSES],
    ['expense_cost_class', EXPENSE_COST_CLASSES],
    ['expense_fixed_kind', EXPENSE_FIXED_KINDS],
  ];

  it.each(PAIRS)('%s', async (typeName, expected) => {
    expect(await enumValues(typeName)).toEqual([...expected]);
  });

  it('has no partially_paid charge status', async () => {
    // Partial payments are not supported in the MVP. If this value ever
    // appears, something has quietly changed the financial model.
    expect(await enumValues('charge_status')).not.toContain('partially_paid');
  });
});

describe('schema — money is never a float', () => {
  const MONEY_COLUMNS: readonly [string, string][] = [
    ['plan_templates', 'monthly_price'],
    ['site_plans', 'monthly_price'],
    ['time_overages', 'estimated_extra_cost'],
    ['overage_approvals', 'rate_at_time_of_approval'],
    ['quotes', 'agreed_price'],
    ['charges', 'amount'],
    ['charges', 'vat_amount'],
    ['payments', 'amount'],
    ['credit_notes', 'amount'],
    ['expenses', 'amount'],
    ['maintenance_surcharges', 'amount'],
    ['technician_hour_cost_overrides', 'amount'],
  ];

  it.each(MONEY_COLUMNS)('%s.%s is numeric(12,2)', async (table, column) => {
    const info = await columnType(table, column);
    expect(info).not.toBeNull();
    expect(info?.data_type).toBe('numeric');
    expect(info?.numeric_precision).toBe(12);
    expect(info?.numeric_scale).toBe(2);
  });

  it('has no double precision or real column anywhere in the schema', async () => {
    const { rows } = await pool.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name
         from information_schema.columns
        where table_schema = 'public'
          and data_type in ('double precision', 'real')`,
    );
    expect(rows).toEqual([]);
  });
});

describe('schema — timestamps carry a time zone', () => {
  it('uses timestamptz for every timestamp column', async () => {
    const { rows } = await pool.query<{ table_name: string; column_name: string }>(
      `select table_name, column_name
         from information_schema.columns
        where table_schema = 'public'
          and data_type = 'timestamp without time zone'`,
    );
    expect(rows).toEqual([]);
  });
});

describe('schema — offline-syncable entities carry a version column', () => {
  const SYNCABLE = [
    'tickets',
    'visits',
    'visit_checklist_instances',
    'sos_requests',
    'time_overages',
  ];

  it.each(SYNCABLE)('%s has a non-null version defaulting to 1', async (table) => {
    const { rows } = await pool.query<{ is_nullable: string; column_default: string | null }>(
      `select is_nullable, column_default
         from information_schema.columns
        where table_schema = 'public' and table_name = $1 and column_name = 'version'`,
      [table],
    );
    expect(rows[0]?.is_nullable).toBe('NO');
    expect(rows[0]?.column_default).toBe('1');
  });
});

describe('schema — idempotency backstop', () => {
  const IDEMPOTENT = ['tickets', 'sos_requests', 'time_overages', 'charges', 'quotes'];

  it.each(IDEMPOTENT)('%s has a unique index on client_change_id', async (table) => {
    const { rows } = await pool.query<{ indexdef: string }>(
      `select indexdef from pg_indexes
        where schemaname = 'public' and tablename = $1 and indexdef ilike '%client_change_id%'`,
      [table],
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((row) => row.indexdef.includes('UNIQUE'))).toBe(true);
  });
});

describe('schema — soft delete and append-only', () => {
  const SOFT_DELETE = [
    'customers',
    'sites',
    'customer_users',
    'employees',
    'visits',
    'tickets',
    'ticket_attachments',
    'quotes',
    'expenses',
    'internal_notes',
    'assets',
  ];

  it.each(SOFT_DELETE)('%s has deleted_at', async (table) => {
    expect(await columnType(table, 'deleted_at')).not.toBeNull();
  });

  const APPEND_ONLY = [
    'audit_log',
    'ticket_status_history',
    'sos_escalation_log',
    // The treatment stage (finding 4, 2026-10-01): a record is history.
    'sos_treatments',
    'overage_approvals',
    'business_events',
    'payments',
    'credit_notes',
    'technician_hour_cost_overrides',
    // Salaries (finding 19): a raise is a new record, never an edit.
    'employee_salaries',
    'employee_salary_benefits',
    // Round 2d part 2: a recorded mark is a fact; edits never touch it.
    'visit_maintenance_completions',
  ];

  it.each(APPEND_ONLY)('%s refuses update and delete', async (table) => {
    const { rows } = await pool.query<{ tgname: string }>(
      `select t.tgname
         from pg_trigger t
         join pg_class c on c.oid = t.tgrelid
         join pg_namespace n on n.oid = c.relnamespace
         join pg_proc p on p.oid = t.tgfoid
        where n.nspname = 'public' and c.relname = $1
          and p.proname = 'forbid_update_and_delete'`,
      [table],
    );
    expect(rows.length).toBe(1);
  });

  it('never soft-deletes a financial ledger row', async () => {
    for (const table of ['charges', 'payments', 'credit_notes', 'audit_log']) {
      expect(await columnType(table, 'deleted_at')).toBeNull();
    }
  });
});

describe('schema — every tenant-scoped table resolves to a site', () => {
  /**
   * Tables that carry site_id directly. The rest resolve through exactly one
   * documented join path, and each of those paths gets an RLS policy and a
   * negative test of its own.
   */
  const DIRECT = [
    'sites',
    'site_plans',
    'visits',
    'tickets',
    'sos_requests',
    'time_overages',
    'quotes',
    'charges',
    'credit_notes',
    'internal_notes',
    'assets',
    'waitlist_entries',
    'customer_user_site_access',
    // Round 2d part 2.
    'site_maintenance_plan_rows',
    'visit_maintenance_completions',
  ];

  it.each(DIRECT)('%s has site_id', async (table) => {
    const info = await columnType(table, table === 'sites' ? 'id' : 'site_id');
    expect(info).not.toBeNull();
  });
});

describe('schema — foreign keys are declared, not assumed', () => {
  it('has no orphan-prone id column without a matching foreign key', async () => {
    // Deliberate exceptions, each for a stated reason:
    //   * polymorphic references no single foreign key can express;
    //   * the auth identity link, which points outside this schema;
    //   * identifiers minted elsewhere — by a client, by the request pipeline,
    //     or by an external provider — which reference no row in this database.
    const ALLOWED_WITHOUT_FK = new Set([
      'charges.source_id',
      'audit_log.entity_id',
      'business_events.related_entity_id',
      'idempotency_keys.actor_id',
      'employees.auth_user_id',
      'customer_users.auth_user_id',
      'audit_log.request_id',
      'notification_deliveries.provider_message_id',
      // The record's id in the temporary CRM it was imported from.
      'leads.external_id',
      'lead_activities.external_id',
      // Unsent offline work handed to the office (§7): the auth identity the
      // sealed database belonged to — outside this schema, and possibly gone —
      // and the polymorphic id of the record the device changed.
      'offline_reconciliation_items.original_auth_user_id',
      'offline_reconciliation_items.entity_id',
      // The notification sink (release gates item 25) copies the business
      // event's polymorphic target, as business_events.related_entity_id is.
      'notification_sink.related_entity_id',
    ]);

    const { rows } = await pool.query<{ table_name: string; column_name: string }>(
      `select c.table_name, c.column_name
         from information_schema.columns c
         join information_schema.tables t
           on t.table_schema = c.table_schema and t.table_name = c.table_name
        where c.table_schema = 'public'
          -- Base tables only. A view cannot carry a foreign key, and the
          -- columns it selects are already constrained where they are stored.
          and t.table_type = 'BASE TABLE'
          and c.column_name like '%\\_id'
          and not exists (
            select 1
              from information_schema.key_column_usage k
              join information_schema.table_constraints tc
                on tc.constraint_name = k.constraint_name
               and tc.table_schema = k.table_schema
             where k.table_schema = 'public'
               and k.table_name = c.table_name
               and k.column_name = c.column_name
               and tc.constraint_type = 'FOREIGN KEY'
          )
        order by c.table_name, c.column_name`,
    );

    const unexpected = rows
      .map((row) => `${row.table_name}.${row.column_name}`)
      .filter((name) => !ALLOWED_WITHOUT_FK.has(name) && !name.endsWith('.client_change_id'));

    expect(unexpected).toEqual([]);
  });
});
