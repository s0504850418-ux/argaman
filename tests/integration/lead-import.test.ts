import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { RATE_LIMIT_POLICIES } from '@argaman/server-core';

import { createPool } from '../helpers/database.ts';
import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  truncateAll,
} from '../helpers/factories.ts';

/**
 * The one-time import from the temporary CRM, against the real database.
 *
 * `docs/TEMP_CRM_IMPORT_CONTRACT.md` makes five promises and every case here
 * is one of them: management only; a dry run that writes nothing; a
 * confirmation that writes everything or nothing; an owner mapped by e-mail
 * and never guessed; and a second import of the same export that creates
 * nothing.
 */

interface RunShape {
  id: string;
  status: string;
  summary: {
    leads: {
      total: number;
      valid: number;
      invalid: number;
      would_create: number;
      would_update: number;
      would_skip: number;
    };
    activities: {
      total: number;
      valid: number;
      invalid: number;
      would_create: number;
      would_skip: number;
    };
    unmapped_owners: string[];
    can_import: boolean;
    applied?: { leads_created: number; leads_updated: number; activities_created: number };
  };
  results: {
    file: string;
    row: number;
    external_id: string | null;
    action: string;
    errors: { column: string; code: string }[];
  }[];
}

const LEAD_COLUMNS = [
  'external_id',
  'business_name',
  'contact_name',
  'phone',
  'email',
  'source',
  'stage',
  'owner_email',
  'notes',
  'next_follow_up_at',
  'lost_reason',
  'won_at',
  'lost_at',
  'created_at',
  'updated_at',
] as const;

const ACTIVITY_COLUMNS = [
  'external_id',
  'lead_external_id',
  'activity_type',
  'body',
  'occurred_at',
  'actor_email',
] as const;

function quote(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function csv(columns: readonly string[], rows: readonly Record<string, string>[]): string {
  const lines = [columns.join(',')];
  for (const row of rows) lines.push(columns.map((column) => quote(row[column] ?? '')).join(','));
  return lines.join('\n');
}

const OWNER_EMAIL = 'office@argaman.test';

const LEAD_ROWS: Record<string, string>[] = [
  {
    external_id: 'recLEAD1',
    business_name: 'מאפיית הבוקר',
    contact_name: 'דנה',
    phone: '052-5551234',
    email: 'dana@example.test',
    source: 'phone',
    stage: 'contacted',
    owner_email: OWNER_EMAIL,
    notes: 'ביקשו הצעה',
    next_follow_up_at: '2026-09-21T09:00:00+03:00',
    created_at: '2026-09-10T08:15:00+03:00',
    updated_at: '2026-09-12T14:30:00+03:00',
  },
  {
    external_id: 'recLEAD2',
    business_name: 'מסעדת הים',
    source: 'website',
    stage: 'won',
    won_at: '2026-09-11T16:00:00+03:00',
    created_at: '2026-09-01T10:00:00+03:00',
  },
  {
    external_id: 'recLEAD3',
    business_name: 'בית קפה',
    source: 'referral',
    stage: 'lost',
    lost_reason: 'בחרו בספק אחר',
    lost_at: '2026-09-08T12:00:00+03:00',
    created_at: '2026-08-20T09:00:00+03:00',
  },
];

const ACTIVITY_ROWS: Record<string, string>[] = [
  {
    external_id: 'recACT1',
    lead_external_id: 'recLEAD1',
    activity_type: 'note_added',
    body: 'שיחה עם דנה, נחזור בשבוע הבא',
    occurred_at: '2026-09-10T08:20:00+03:00',
    actor_email: OWNER_EMAIL,
  },
  {
    external_id: 'recACT2',
    lead_external_id: 'recLEAD3',
    activity_type: 'note_added',
    body: 'הודיעו על ספק אחר',
    occurred_at: '2026-09-08T11:55:00+03:00',
  },
];

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);

  ownerAdmin = await createEmployee(pool, 'owner_admin');
  officeStaff = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician');
  // The address an employee signs in with is the one an export names.
  await pool.query(`update auth.users set email = $1 where id = $2`, [
    OWNER_EMAIL,
    officeStaff.authUserId,
  ]);

  const customerId = await createCustomer(pool, 'לקוח קיים');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
});

async function preview(
  as: string,
  leads: readonly Record<string, string>[] = LEAD_ROWS,
  activities: readonly Record<string, string>[] | null = ACTIVITY_ROWS,
  now?: Date,
) {
  return api.post(
    '/lead-imports',
    {
      external_source: 'airtable',
      leads_file_name: 'leads.csv',
      activities_file_name: activities === null ? null : 'activities.csv',
      leads_csv: csv(LEAD_COLUMNS, leads),
      activities_csv: activities === null ? null : csv(ACTIVITY_COLUMNS, activities),
    },
    { as, ...(now === undefined ? {} : { now }) },
  );
}

async function confirm(as: string, runId: string, expected: number, now?: Date) {
  return api.post(
    `/lead-imports/${runId}/confirm`,
    { expected_lead_rows: expected },
    { as, ...(now === undefined ? {} : { now }) },
  );
}

/**
 * Waits until this many backends are queued on a lock, or ten seconds pass.
 *
 * What makes the races below deterministic: the test holds a lock, fires the
 * request, and releases the lock only once PostgreSQL itself reports the
 * request waiting on it.
 */
async function lockWaiters(expected: number): Promise<void> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where wait_event_type = 'Lock' and datname = current_database()`,
    );
    if ((rows[0]?.n ?? 0) >= expected || Date.now() > deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function count(table: string, where = 'true'): Promise<number> {
  const { rows } = await pool.query<{ n: string }>(
    `select count(*)::text as n from public.${table} where ${where}`,
  );
  return Number(rows[0]!.n);
}

describe('who may import', () => {
  it('is management only, whatever the matrix grants the office for a single lead', async () => {
    expect(errorCode(await preview(officeStaff.authUserId))).toBe('ROLE_NOT_PERMITTED');
    expect(errorCode(await preview(technician.authUserId))).toBe('ROLE_NOT_PERMITTED');
    expect(errorCode(await preview(accountOwner.authUserId))).toBe('ROLE_NOT_PERMITTED');

    const run = expectData<RunShape>(await preview(ownerAdmin.authUserId));
    expect(run.status).toBe('previewed');
  });

  it('keeps the run history to management as well', async () => {
    const run = expectData<RunShape>(await preview(ownerAdmin.authUserId));

    expect(errorCode(await api.get('/lead-imports', { as: officeStaff.authUserId }))).toBe(
      'ROLE_NOT_PERMITTED',
    );
    expect(
      errorCode(await api.get(`/lead-imports/${run.id}`, { as: officeStaff.authUserId })),
    ).toBe('ROLE_NOT_PERMITTED');

    const list = expectData<{ items: { id: string }[] }>(
      await api.get('/lead-imports', { as: ownerAdmin.authUserId }),
    );
    expect(list.items.map((item) => item.id)).toEqual([run.id]);
  });
});

describe('the dry run', () => {
  it('plans every row and writes nothing', async () => {
    const run = expectData<RunShape>(await preview(ownerAdmin.authUserId));

    expect(run.summary.leads).toEqual({
      total: 3,
      valid: 3,
      invalid: 0,
      would_create: 3,
      would_update: 0,
      would_skip: 0,
    });
    expect(run.summary.activities).toMatchObject({ total: 2, valid: 2, would_create: 2 });
    expect(run.summary.unmapped_owners).toEqual([]);
    expect(run.summary.can_import).toBe(true);

    expect(await count('leads')).toBe(0);
    expect(await count('lead_activities')).toBe(0);
    expect(await count('lead_import_runs')).toBe(1);
  });

  it('names every wrong row and column, and refuses the whole file', async () => {
    const run = expectData<RunShape>(
      await preview(ownerAdmin.authUserId, [
        ...LEAD_ROWS,
        { external_id: 'recBAD1', business_name: '', source: 'fax', stage: 'new' },
        {
          external_id: 'recBAD2',
          business_name: 'ללא סיבה',
          source: 'phone',
          stage: 'lost',
          created_at: '10/09/2026',
        },
        { external_id: 'recLEAD1', business_name: 'כפול', source: 'phone', stage: 'new' },
      ]),
    );

    expect(run.status).toBe('failed');
    expect(run.summary.can_import).toBe(false);
    expect(run.summary.leads).toMatchObject({ total: 6, valid: 3, invalid: 3 });

    const failures = run.results
      .filter((row) => row.action === 'error')
      .map((row) => [row.row, row.errors.map((issue) => `${issue.column}:${issue.code}`)]);
    expect(failures).toEqual([
      [5, expect.arrayContaining(['business_name:REQUIRED', 'source:INVALID_SOURCE'])],
      [
        6,
        expect.arrayContaining([
          'lost_reason:REQUIRED',
          'lost_at:REQUIRED',
          'created_at:INVALID_TIMESTAMP',
        ]),
      ],
      [7, ['external_id:DUPLICATE_IN_FILE']],
    ]);

    expect(errorCode(await confirm(ownerAdmin.authUserId, run.id, 6))).toBe(
      'INVALID_STATUS_TRANSITION',
    );
    expect(await count('leads')).toBe(0);
  });

  it('reports an owner it cannot map, by address, and never guesses one', async () => {
    // Somebody who has left still has a sign-in address; it maps to nobody
    // active, and the import says so rather than assigning their leads.
    const gone = await createEmployee(pool, 'office_staff', { status: 'disabled' });
    await pool.query(`update auth.users set email = $1 where id = $2`, [
      'gone@argaman.test',
      gone.authUserId,
    ]);

    const run = expectData<RunShape>(
      await preview(ownerAdmin.authUserId, [
        { ...LEAD_ROWS[0]!, owner_email: 'Nobody@Argaman.test' },
        { ...LEAD_ROWS[1]!, owner_email: 'gone@argaman.test' },
        LEAD_ROWS[2]!,
      ]),
    );

    expect(run.summary.unmapped_owners).toEqual(['gone@argaman.test', 'nobody@argaman.test']);
    expect(run.summary.leads).toMatchObject({ valid: 1, invalid: 2, would_create: 1 });
    // The activity on the first lead fails with it; only the lead rows are asserted here.
    expect(
      run.results
        .filter((row) => row.file === 'leads' && row.action === 'error')
        .map((row) => row.errors),
    ).toEqual([
      [expect.objectContaining({ column: 'owner_email', code: 'UNMAPPED_OWNER' })],
      [expect.objectContaining({ column: 'owner_email', code: 'UNMAPPED_OWNER' })],
    ]);
    expect(run.summary.can_import).toBe(false);
  });

  it('refuses an activity for a lead it cannot find', async () => {
    const run = expectData<RunShape>(
      await preview(ownerAdmin.authUserId, LEAD_ROWS, [
        ...ACTIVITY_ROWS,
        {
          external_id: 'recACT9',
          lead_external_id: 'recNOWHERE',
          activity_type: 'note_added',
          body: 'x',
          occurred_at: '2026-09-01T00:00:00Z',
        },
      ]),
    );

    expect(run.summary.activities).toMatchObject({ total: 3, valid: 2, invalid: 1 });
    expect(run.results.find((row) => row.external_id === 'recACT9')?.errors).toEqual([
      expect.objectContaining({ column: 'lead_external_id', code: 'UNKNOWN_LEAD' }),
    ]);
    expect(run.summary.can_import).toBe(false);
  });
});

describe('the confirmation', () => {
  it('writes the leads with their identity, their dates, their owner and their outcome', async () => {
    const run = expectData<RunShape>(await preview(ownerAdmin.authUserId));
    const done = expectData<RunShape>(await confirm(ownerAdmin.authUserId, run.id, 3));

    expect(done.status).toBe('imported');
    expect(done.summary.applied).toEqual({
      leads_created: 3,
      leads_updated: 0,
      activities_created: 2,
    });

    const { rows } = await pool.query<{
      external_source: string;
      external_id: string;
      stage: string;
      assigned_employee_id: string | null;
      lost_reason: string | null;
      won_at: Date | null;
      lost_at: Date | null;
      created_at: Date;
      updated_at: Date;
      next_follow_up_at: Date | null;
      created_by_employee_id: string;
    }>(
      `select external_source, external_id, stage::text as stage, assigned_employee_id, lost_reason,
              won_at, lost_at, created_at, updated_at, next_follow_up_at, created_by_employee_id
         from public.leads order by external_id`,
    );
    expect(rows.map((row) => row.external_id)).toEqual(['recLEAD1', 'recLEAD2', 'recLEAD3']);
    expect(rows.every((row) => row.external_source === 'airtable')).toBe(true);
    expect(rows.every((row) => row.created_by_employee_id === ownerAdmin.employeeId)).toBe(true);

    const first = rows[0]!;
    expect(first.stage).toBe('contacted');
    expect(first.assigned_employee_id).toBe(officeStaff.employeeId);
    expect(first.created_at.toISOString()).toBe('2026-09-10T05:15:00.000Z');
    expect(first.updated_at.toISOString()).toBe('2026-09-12T11:30:00.000Z');
    expect(first.next_follow_up_at?.toISOString()).toBe('2026-09-21T06:00:00.000Z');

    const won = rows[1]!;
    expect(won.stage).toBe('won');
    expect(won.won_at?.toISOString()).toBe('2026-09-11T13:00:00.000Z');

    const lost = rows[2]!;
    expect(lost.stage).toBe('lost');
    expect(lost.lost_reason).toBe('בחרו בספק אחר');
    expect(lost.lost_at?.toISOString()).toBe('2026-09-08T09:00:00.000Z');
  });

  it('writes the timeline and the audit trail, and dates the imported entries when they happened', async () => {
    const run = expectData<RunShape>(await preview(ownerAdmin.authUserId));
    expectData<RunShape>(await confirm(ownerAdmin.authUserId, run.id, 3));

    const { rows: activities } = await pool.query<{
      external_id: string | null;
      activity_type: string;
      actor_employee_id: string | null;
      occurred_at: Date;
    }>(
      `select a.external_id, a.activity_type::text as activity_type, a.actor_employee_id, a.occurred_at
         from public.lead_activities a
         join public.leads l on l.id = a.lead_id
        where l.external_id = 'recLEAD1'
        order by a.occurred_at, a.activity_type`,
    );
    // Several entries share an instant, so the set is what is asserted.
    expect(new Set(activities.map((row) => row.activity_type))).toEqual(
      new Set([
        'created',
        'assignment_changed',
        'note_added',
        'follow_up_scheduled',
        'stage_changed',
      ]),
    );
    expect(activities).toHaveLength(5);
    const note = activities.find((row) => row.external_id === 'recACT1')!;
    expect(note.actor_employee_id).toBe(officeStaff.employeeId);
    expect(note.occurred_at.toISOString()).toBe('2026-09-10T05:20:00.000Z');
    const opened = activities.find((row) => row.activity_type === 'created')!;
    expect(opened.occurred_at.toISOString()).toBe('2026-09-10T05:15:00.000Z');

    const { rows: audit } = await pool.query<{ action: string; entity_type: string }>(
      `select action, entity_type from public.audit_log order by created_at, action`,
    );
    expect(audit.filter((row) => row.action === 'lead.created')).toHaveLength(3);
    expect(audit.filter((row) => row.action === 'lead.imported')).toEqual([
      { action: 'lead.imported', entity_type: 'lead_import_runs' },
    ]);
  });

  it('creates nothing when the same export is imported again', async () => {
    const first = expectData<RunShape>(await preview(ownerAdmin.authUserId));
    expectData<RunShape>(await confirm(ownerAdmin.authUserId, first.id, 3));

    const second = expectData<RunShape>(await preview(ownerAdmin.authUserId));
    expect(second.summary.leads).toMatchObject({ would_create: 0, would_update: 0, would_skip: 3 });
    expect(second.summary.activities).toMatchObject({ would_create: 0, would_skip: 2 });

    // The same files: the preview warns, and continuing is an explicit
    // decision (DECISIONS.md section 40). The rows are still protected.
    const done = expectData<RunShape>(
      await api.post(
        `/lead-imports/${second.id}/confirm`,
        { expected_lead_rows: 3, confirm_duplicate: true },
        { as: ownerAdmin.authUserId },
      ),
    );
    expect(done.summary.applied).toEqual({
      leads_created: 0,
      leads_updated: 0,
      activities_created: 0,
    });
    expect(await count('leads')).toBe(3);
    expect(await count('lead_activities', `external_id is not null`)).toBe(2);
    expect(await count('audit_log', `action = 'lead.created'`)).toBe(3);
  });

  it('updates a changed lead, moves its stage forward, and refuses to move it back', async () => {
    const first = expectData<RunShape>(await preview(ownerAdmin.authUserId));
    expectData<RunShape>(await confirm(ownerAdmin.authUserId, first.id, 3));

    const changed = expectData<RunShape>(
      await preview(ownerAdmin.authUserId, [
        { ...LEAD_ROWS[0]!, phone: '052-0000000', stage: 'negotiation' },
        LEAD_ROWS[1]!,
        { ...LEAD_ROWS[2]!, stage: 'contacted', lost_reason: '', lost_at: '' },
      ]),
    );

    expect(changed.summary.leads).toMatchObject({ would_update: 1, would_skip: 1, invalid: 1 });
    expect(changed.results.find((row) => row.external_id === 'recLEAD3')?.errors).toEqual([
      expect.objectContaining({ column: 'stage', code: 'STAGE_LOCKED' }),
    ]);

    const forwardOnly = expectData<RunShape>(
      await preview(ownerAdmin.authUserId, [
        { ...LEAD_ROWS[0]!, phone: '052-0000000', stage: 'negotiation' },
        LEAD_ROWS[1]!,
        LEAD_ROWS[2]!,
      ]),
    );
    expectData<RunShape>(await confirm(ownerAdmin.authUserId, forwardOnly.id, 3));

    const { rows } = await pool.query<{ phone: string; stage: string }>(
      `select phone, stage::text as stage from public.leads where external_id = 'recLEAD1'`,
    );
    expect(rows[0]).toEqual({ phone: '052-0000000', stage: 'negotiation' });
    expect(await count('leads')).toBe(3);

    const backwards = expectData<RunShape>(
      await preview(ownerAdmin.authUserId, [
        { ...LEAD_ROWS[0]!, stage: 'new' },
        LEAD_ROWS[1]!,
        LEAD_ROWS[2]!,
      ]),
    );
    expect(backwards.results.find((row) => row.external_id === 'recLEAD1')?.errors).toEqual([
      expect.objectContaining({ column: 'stage', code: 'STAGE_NOT_ALLOWED' }),
    ]);
  });

  it('refuses a confirmation that does not match the preview, and a second confirmation', async () => {
    const run = expectData<RunShape>(await preview(ownerAdmin.authUserId));

    expect(errorCode(await confirm(ownerAdmin.authUserId, run.id, 2))).toBe('CONFLICT');
    expect(await count('leads')).toBe(0);

    expectData<RunShape>(await confirm(ownerAdmin.authUserId, run.id, 3));
    expect(errorCode(await confirm(ownerAdmin.authUserId, run.id, 3))).toBe(
      'INVALID_STATUS_TRANSITION',
    );
    expect(await count('leads')).toBe(3);
  });

  it('writes nothing when the database moved under a clean preview', async () => {
    const first = expectData<RunShape>(await preview(ownerAdmin.authUserId));
    expectData<RunShape>(await confirm(ownerAdmin.authUserId, first.id, 3));

    const second = expectData<RunShape>(
      await preview(ownerAdmin.authUserId, [
        { ...LEAD_ROWS[0]!, notes: 'עודכן בייצוא' },
        LEAD_ROWS[1]!,
        LEAD_ROWS[2]!,
      ]),
    );
    expect(second.summary.can_import).toBe(true);

    // Somebody closes the lead by hand between the preview and the confirmation.
    await pool.query(
      `update public.leads set stage = 'lost', lost_reason = 'סגור ידנית', lost_at = now()
        where external_id = 'recLEAD1'`,
    );

    expect(errorCode(await confirm(ownerAdmin.authUserId, second.id, 3))).toBe('VALIDATION_FAILED');
    const { rows } = await pool.query<{ notes: string | null; status: string }>(
      `select l.notes, r.status from public.leads l, public.lead_import_runs r
        where l.external_id = 'recLEAD1' and r.id = $1`,
      [second.id],
    );
    expect(rows[0]).toEqual({ notes: 'ביקשו הצעה', status: 'failed' });
  });
});

describe('a confirmation that races another', () => {
  it('refuses a run that was imported while it waited, and writes nothing', async () => {
    // QA finding D6. The status used to be checked before the transaction and
    // the final update was unconditional, so a confirmation that passed the
    // check and then waited behind another one imported the run a second
    // time: a second audit entry, and a second set of writes.
    const run = expectData<RunShape>(await preview(ownerAdmin.authUserId));

    const other = await pool.connect();
    let pending: ReturnType<typeof confirm> | undefined;
    try {
      await other.query('begin');
      await other.query('select id from public.lead_import_runs where id = $1 for update', [
        run.id,
      ]);

      pending = confirm(ownerAdmin.authUserId, run.id, 3);
      await lockWaiters(1);

      // Another confirmation finished first.
      await other.query(
        `update public.lead_import_runs set status = 'imported', imported_at = now() where id = $1`,
        [run.id],
      );
      await other.query('commit');
    } finally {
      other.release();
    }

    expect(errorCode(await pending)).toBe('INVALID_STATUS_TRANSITION');
    expect(await count('leads')).toBe(0);
    expect(await count('lead_activities')).toBe(0);
    expect(await count('audit_log', `action = 'lead.imported'`)).toBe(0);
  });

  it('imports once and audits once when two confirmations arrive together', async () => {
    const run = expectData<RunShape>(await preview(ownerAdmin.authUserId));

    const other = await pool.connect();
    let first: ReturnType<typeof confirm> | undefined;
    let second: ReturnType<typeof confirm> | undefined;
    try {
      await other.query('begin');
      await other.query('select id from public.lead_import_runs where id = $1 for update', [
        run.id,
      ]);
      // Two separate requests, two idempotency keys: not a retry, a race.
      first = confirm(ownerAdmin.authUserId, run.id, 3);
      second = confirm(ownerAdmin.authUserId, run.id, 3);
      await lockWaiters(2);
      await other.query('rollback');
    } finally {
      other.release();
    }

    const outcomes = await Promise.all([first, second]);
    const codes = outcomes.map((call) => (call.status < 300 ? 'OK' : errorCode(call))).sort();

    expect(codes).toEqual(['INVALID_STATUS_TRANSITION', 'OK']);
    expect(await count('leads')).toBe(3);
    expect(await count('lead_activities', `external_id is not null`)).toBe(2);
    expect(await count('audit_log', `action = 'lead.imported'`)).toBe(1);
  });
});

describe('throttling', () => {
  it('limits previews per person, in the same style as the other imports', async () => {
    const policy = RATE_LIMIT_POLICIES['POST /lead-imports'];
    expect(policy).toBeDefined();
    const at = new Date('2026-09-14T08:05:00.000Z');
    const oneLead = [LEAD_ROWS[1]!];

    for (let attempt = 0; attempt < policy!.limit; attempt += 1) {
      const response = await preview(ownerAdmin.authUserId, oneLead, null, at);
      expect(response.status, `preview ${String(attempt + 1)} should have been served`).toBe(201);
    }

    const refused = await preview(ownerAdmin.authUserId, oneLead, null, at);
    expect(refused.status).toBe(429);
    expect(errorCode(refused)).toBe('RATE_LIMITED');
  });

  it('still lets a person confirm after using the preview allowance on a stubborn file', async () => {
    const at = new Date('2026-09-14T09:05:00.000Z');
    const previewLimit = RATE_LIMIT_POLICIES['POST /lead-imports']!.limit;
    const confirmPolicy = RATE_LIMIT_POLICIES['POST /lead-imports/:id/confirm'];
    expect(confirmPolicy).toBeDefined();
    expect(confirmPolicy!.bucket).toBe(RATE_LIMIT_POLICIES['POST /lead-imports']!.bucket);
    expect(confirmPolicy!.limit).toBeGreaterThan(previewLimit);

    let last: RunShape | undefined;
    for (let attempt = 0; attempt < previewLimit; attempt += 1) {
      last = expectData<RunShape>(
        await preview(ownerAdmin.authUserId, LEAD_ROWS, ACTIVITY_ROWS, at),
      );
    }
    const confirmed = await confirm(ownerAdmin.authUserId, last!.id, 3, at);
    expect(confirmed.status).toBe(200);
  });
});

describe('the same files imported twice (DECISIONS.md section 40)', () => {
  it('warns in the preview, refuses without an explicit confirmation, and records the one given', async () => {
    const first = expectData<{ id: string; duplicate_warning: string | null }>(
      await preview(ownerAdmin.authUserId),
    );
    expect(first.duplicate_warning).toBeNull();
    expectData(await confirm(ownerAdmin.authUserId, first.id, LEAD_ROWS.length));

    const second = expectData<{
      id: string;
      duplicate_of: { id: string } | null;
      duplicate_warning: string | null;
    }>(await preview(ownerAdmin.authUserId));
    expect(second.duplicate_of?.id).toBe(first.id);
    expect(second.duplicate_warning).toMatch(
      /^הקובץ נראה זהה לייבוא מ-\d{2}\/\d{2}\/\d{4} על ידי /,
    );

    // A warning, not a block — but continuing is a decision someone makes.
    const unconfirmed = await confirm(ownerAdmin.authUserId, second.id, LEAD_ROWS.length);
    expect(errorCode(unconfirmed)).toBe('IMPORT_DUPLICATE_UNCONFIRMED');

    const confirmed = expectData<{ status: string; duplicate_confirmed_at: string | null }>(
      await api.post(
        `/lead-imports/${second.id}/confirm`,
        { expected_lead_rows: LEAD_ROWS.length, confirm_duplicate: true },
        { as: ownerAdmin.authUserId },
      ),
    );
    expect(confirmed.status).toBe('imported');
    expect(confirmed.duplicate_confirmed_at).not.toBeNull();

    const { rows } = await pool.query<{ by: string }>(
      `select duplicate_confirmed_by_employee_id as by from public.lead_import_runs where id = $1`,
      [second.id],
    );
    expect(rows[0]!.by).toBe(ownerAdmin.employeeId);
    const audit = await pool.query(
      `select 1 from public.audit_log where action = 'import.duplicate_confirmed' and entity_id = $1`,
      [second.id],
    );
    expect(audit.rows).toHaveLength(1);
    // Nothing was created twice: the rows are still protected by their external ids.
    const leads = await pool.query<{ n: number }>(`select count(*)::int as n from public.leads`);
    expect(leads.rows[0]!.n).toBe(LEAD_ROWS.length);
  });
});
