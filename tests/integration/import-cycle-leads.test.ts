import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { RATE_LIMIT_POLICIES, windowStart } from '@argaman/server-core';
import { MAX_IMPORT_CSV_CHARS } from '@argaman/shared-validation';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { ApiCall, TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createLead,
  createSite,
  truncateAll,
} from '../helpers/factories.ts';
import { canReadAny } from '../helpers/rls.ts';
import { buildXlsx } from '../helpers/xlsx-writer.ts';

/**
 * The lead import from the temporary CRM, the whole cycle, as a release gate
 * (item 22).
 *
 * Doc 2 section 12's flow — "Upload → Parse → Validate → Preview → Errors →
 * User Confirmation → Import Transaction → Result Report" — as the contract
 * shapes it for this import (`docs/TEMP_CRM_IMPORT_CONTRACT.md`): two CSV
 * files, not a workbook (§1: "CSV, UTF-8, RFC 4180 quoting, header row
 * first"), carried in the body of the preview, which parses, validates and
 * plans them and records the run with every row's verdict; then a
 * confirmation that plans the stored files again inside one transaction and
 * writes all of it or none of it.
 *
 * The files below are written the way Airtable's "Download CSV" writes them —
 * CRLF line ends, quoted fields holding commas, quotes and line breaks — and
 * go through the real router and handlers into the
 * embedded PostgreSQL this suite starts for itself, never Staging.
 */

interface RowResult {
  file: string;
  row: number;
  external_id: string | null;
  action: string;
  errors: { row: number; column: string; code: string; message: string }[];
}

interface Summary {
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
}

interface Run {
  id: string;
  status: string;
  summary: Summary;
  results?: RowResult[];
  imported_at: string | null;
  duplicate_of: { id: string } | null;
  duplicate_warning: string | null;
  duplicate_confirmed_at: string | null;
  duplicate_confirmed_by_name: string | null;
  applied?: { leads_created: number; leads_updated: number; activities_created: number };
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
];
const ACTIVITY_COLUMNS = [
  'external_id',
  'lead_external_id',
  'activity_type',
  'body',
  'occurred_at',
  'actor_email',
];

const OWNER_EMAIL = 'office@argaman.test';

type Row = Record<string, string>;

const LEADS: Row[] = [
  {
    external_id: 'recA1',
    business_name: 'מאפיית הבוקר',
    contact_name: 'דנה "הבוקר" לוי',
    phone: '052-5551234',
    email: 'dana@example.test',
    source: 'phone',
    stage: 'contacted',
    owner_email: OWNER_EMAIL,
    notes: 'ביקשו הצעה, כולל תחזוקה\nשורה שנייה בהערה',
    next_follow_up_at: '2026-09-30T09:00:00+03:00',
    created_at: '2026-09-10T08:15:00+03:00',
    updated_at: '2026-09-12T14:30:00+03:00',
  },
  {
    external_id: 'recA2',
    business_name: 'מסעדת הים',
    source: 'website',
    stage: 'won',
    won_at: '2026-09-11T16:00:00+03:00',
    created_at: '2026-09-01T10:00:00+03:00',
  },
  {
    external_id: 'recA3',
    business_name: 'בית קפה',
    source: 'referral',
    stage: 'lost',
    lost_reason: 'בחרו בספק אחר',
    lost_at: '2026-09-08T12:00:00+03:00',
    created_at: '2026-08-20T09:00:00+03:00',
  },
];

const ACTIVITIES: Row[] = [
  {
    external_id: 'recN1',
    lead_external_id: 'recA1',
    activity_type: 'note_added',
    body: 'שיחה עם דנה, נחזור בשבוע הבא',
    occurred_at: '2026-09-10T08:20:00+03:00',
    actor_email: OWNER_EMAIL,
  },
  {
    external_id: 'recN2',
    lead_external_id: 'recA3',
    activity_type: 'note_added',
    body: 'הודיעו על ספק אחר',
    occurred_at: '2026-09-08T11:55:00+03:00',
  },
];

function quote(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * A CSV the way Airtable's "Download CSV" writes one: CRLF, RFC 4180 quoting.
 *
 * Without the byte-order mark Excel adds, and only because of where these
 * tests run: the local embedded database is WIN1255, which has no U+FEFF, so
 * a run that stores the file as sent cannot hold one here (Supabase is UTF-8
 * and holds it). That the reader drops the mark is proven without a database
 * (tests/unit/workbook.test.ts, "strips the byte-order mark Excel puts at the
 * front").
 */
function csv(columns: readonly string[], rows: readonly Row[]): string {
  const lines = [columns.join(',')];
  for (const row of rows) lines.push(columns.map((column) => quote(row[column] ?? '')).join(','));
  return `${lines.join('\r\n')}\r\n`;
}

let pool: Pool;
let api: TestApi;

let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteEmployee: { customerUserId: string; authUserId: string };

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);

  owner = await createEmployee(pool, 'owner_admin', { fullName: 'רונית מנהלת' });
  office = await createEmployee(pool, 'office_staff');
  senior = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician');
  // An export names an owner by the address they sign in with (contract §4).
  await pool.query(`update auth.users set email = $1 where id = $2`, [
    OWNER_EMAIL,
    office.authUserId,
  ]);

  const customerId = await createCustomer(pool, 'לקוח קיים');
  const siteId = await createSite(pool, customerId, 'סניף');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
    siteIds: [siteId],
  });
});

function preview(
  as: string,
  files: { leads?: string; activities?: string | null } = {},
  now?: Date,
): Promise<ApiCall> {
  return api.post(
    '/lead-imports',
    {
      external_source: 'airtable',
      leads_file_name: 'leads.csv',
      activities_file_name: files.activities === null ? null : 'activities.csv',
      leads_csv: files.leads ?? csv(LEAD_COLUMNS, LEADS),
      activities_csv:
        files.activities === null ? null : (files.activities ?? csv(ACTIVITY_COLUMNS, ACTIVITIES)),
    },
    { as, ...(now === undefined ? {} : { now }) },
  );
}

function confirm(
  as: string,
  runId: string,
  body: { expected_lead_rows: number; confirm_duplicate?: boolean },
  now?: Date,
): Promise<ApiCall> {
  return api.post(`/lead-imports/${runId}/confirm`, body, { as, ...(now ? { now } : {}) });
}

async function count(table: string, where = 'true'): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n from public.${table} where ${where}`,
  );
  return rows[0]!.n;
}

async function runStatus(runId: string): Promise<string> {
  const { rows } = await pool.query<{ status: string }>(
    `select status from public.lead_import_runs where id = $1`,
    [runId],
  );
  return rows[0]!.status;
}

/** Everything a confirmation could have written, in one look. */
async function footprint(): Promise<{
  leads: number;
  imported: number;
  activities: number;
  audit: number;
}> {
  return {
    leads: await count('leads'),
    imported: await count('leads', `external_id is not null`),
    activities: await count('lead_activities'),
    audit: await count(
      'audit_log',
      `action in ('lead.created', 'lead.imported', 'import.duplicate_confirmed')`,
    ),
  };
}

const EMPTY = { leads: 0, imported: 0, activities: 0, audit: 0 };

function verdicts(results: readonly RowResult[] | undefined): string[] {
  return (results ?? []).map(
    (result) =>
      `${result.file}:${String(result.row)}:${result.action}:` +
      result.errors
        .map((error) => `${error.column}/${error.code}`)
        .sort()
        .join('+'),
  );
}

// ---------------------------------------------------------------------------

describe('the whole cycle on real CSV exports', () => {
  it('reads, validates, previews, waits for a yes, imports in one transaction and reports', async () => {
    // A lead opened by hand with the same business name: the contract (§1.2)
    // never matches it by name, so the import must leave it alone.
    const handMade = await createLead(pool, owner.employeeId, { businessName: 'מאפיית הבוקר' });
    const before = await footprint();

    // Upload, parse, validate and preview: one request, recorded, nothing written.
    const shown = await preview(owner.authUserId);
    expect(shown.status).toBe(201);
    const run = expectData<Run>(shown);
    expect(run.status).toBe('previewed');
    expect(run.summary).toEqual({
      leads: { total: 3, valid: 3, invalid: 0, would_create: 3, would_update: 0, would_skip: 0 },
      activities: { total: 2, valid: 2, invalid: 0, would_create: 2, would_skip: 0 },
      unmapped_owners: [],
      can_import: true,
    });
    expect(verdicts(run.results)).toEqual([
      'leads:2:create:',
      'leads:3:create:',
      'leads:4:create:',
      'activities:2:create:',
      'activities:3:create:',
    ]);
    expect(run.duplicate_warning).toBeNull();
    expect(await footprint()).toEqual(before);
    expect(await count('lead_import_runs')).toBe(1);

    // The preview is kept: the same verdicts, read back later.
    const kept = expectData<Run>(
      await api.get(`/lead-imports/${run.id}`, { as: owner.authUserId }),
    );
    expect(kept.summary).toEqual(run.summary);
    expect(verdicts(kept.results)).toEqual(verdicts(run.results));

    // The confirmation names the preview it agrees with.
    const done = expectData<Run>(
      await confirm(owner.authUserId, run.id, { expected_lead_rows: 3 }),
    );
    expect(done.status).toBe('imported');
    expect(done.imported_at).not.toBeNull();
    expect(done.applied).toEqual({ leads_created: 3, leads_updated: 0, activities_created: 2 });

    // What was written: three leads with their identity, the timeline, the audit.
    const { rows } = await pool.query<{
      external_id: string | null;
      business_name: string;
      contact_name: string | null;
      notes: string | null;
      stage: string;
      assigned_employee_id: string | null;
    }>(
      `select external_id, business_name, contact_name, notes, stage::text as stage,
              assigned_employee_id
         from public.leads order by external_id nulls first`,
    );
    expect(rows.map((row) => [row.external_id, row.business_name, row.stage])).toEqual([
      [null, 'מאפיית הבוקר', 'new'],
      ['recA1', 'מאפיית הבוקר', 'contacted'],
      ['recA2', 'מסעדת הים', 'won'],
      ['recA3', 'בית קפה', 'lost'],
    ]);
    // The quoting survived: a quote, a comma and a line break inside a field.
    expect(rows[1]!.contact_name).toBe('דנה "הבוקר" לוי');
    expect(rows[1]!.notes).toBe('ביקשו הצעה, כולל תחזוקה\nשורה שנייה בהערה');
    expect(rows[1]!.assigned_employee_id).toBe(office.employeeId);
    const { rows: untouched } = await pool.query<{ id: string }>(
      `select id from public.leads where external_id is null`,
    );
    expect(untouched).toEqual([{ id: handMade }]);

    expect(await count('lead_activities', `external_id is not null`)).toBe(2);
    expect(await count('audit_log', `action = 'lead.created'`)).toBe(3);
    const { rows: audit } = await pool.query<{ new_value: Record<string, unknown> }>(
      `select new_value from public.audit_log where action = 'lead.imported' and entity_id = $1`,
      [run.id],
    );
    expect(audit).toEqual([
      {
        new_value: expect.objectContaining({
          external_source: 'airtable',
          leads_file_name: 'leads.csv',
          activities_file_name: 'activities.csv',
          leads_created: 3,
          leads_updated: 0,
          activities_created: 2,
          leads_skipped: 0,
          activities_skipped: 0,
        }) as unknown,
      },
    ]);

    // The result report stays on the run and in the history.
    const report = expectData<Run>(
      await api.get(`/lead-imports/${run.id}`, { as: owner.authUserId }),
    );
    expect(report.status).toBe('imported');
    expect(report.summary.applied).toEqual(done.applied);
    const history = expectData<{ items: { id: string; status: string }[] }>(
      await api.get('/lead-imports', { as: owner.authUserId }),
    );
    expect(history.items).toEqual([expect.objectContaining({ id: run.id, status: 'imported' })]);
  });
});

describe('files with wrong rows', () => {
  it('names every wrong row and column, keeps the verdicts, and imports none of the file', async () => {
    const run = expectData<Run>(
      await preview(owner.authUserId, {
        leads: csv(LEAD_COLUMNS, [
          LEADS[0]!,
          // A bare date, and a date that is not one.
          {
            external_id: 'recD1',
            business_name: 'תאריכים',
            source: 'phone',
            stage: 'new',
            created_at: '2026-09-10',
            next_follow_up_at: 'מחר בבוקר',
          },
          // A telephone longer than the contract's forty characters.
          {
            external_id: 'recP1',
            business_name: 'טלפון',
            source: 'phone',
            stage: 'new',
            phone: '052-5551234 / 03-5551234 / 054-5551234 / שלוחה 12',
          },
          {
            external_id: 'recE1',
            business_name: 'דוא״ל',
            source: 'phone',
            stage: 'new',
            email: 'לא כתובת',
          },
          // Required cells left empty.
          { external_id: 'recR1', business_name: '', source: '', stage: 'new' },
          // A value outside the contract's list, and an outcome without its evidence.
          { external_id: 'recS1', business_name: 'שלב', source: 'phone', stage: 'closed' },
          { external_id: 'recL1', business_name: 'אבוד', source: 'phone', stage: 'lost' },
          // The same record twice in one file.
          { ...LEADS[0]!, business_name: 'כפול' },
        ]),
        activities: null,
      }),
    );

    expect(run.status).toBe('failed');
    expect(run.summary.can_import).toBe(false);
    expect(run.summary.leads).toMatchObject({ total: 8, valid: 1, invalid: 7 });
    expect(verdicts(run.results)).toEqual([
      'leads:2:create:',
      'leads:3:error:created_at/INVALID_TIMESTAMP+next_follow_up_at/INVALID_TIMESTAMP',
      'leads:4:error:phone/TOO_LONG',
      'leads:5:error:email/INVALID_EMAIL',
      'leads:6:error:business_name/REQUIRED+source/REQUIRED',
      'leads:7:error:stage/INVALID_STAGE',
      'leads:8:error:lost_at/REQUIRED+lost_reason/REQUIRED',
      'leads:9:error:external_id/DUPLICATE_IN_FILE',
    ]);
    expect(
      (run.results ?? []).flatMap((result) => result.errors).every((error) => error.message !== ''),
    ).toBe(true);

    // Kept on the run for the screen that shows it; refused at the confirmation.
    const kept = expectData<Run>(
      await api.get(`/lead-imports/${run.id}`, { as: owner.authUserId }),
    );
    expect(verdicts(kept.results)).toEqual(verdicts(run.results));
    expect(errorCode(await confirm(owner.authUserId, run.id, { expected_lead_rows: 8 }))).toBe(
      'INVALID_STATUS_TRANSITION',
    );
    expect(await footprint()).toEqual(EMPTY);
  });

  it('refuses a header with a column outside the contract, a missing one, or one twice', async () => {
    const cases: [string, string][] = [
      [`${LEAD_COLUMNS.join(',')},budget`, 'budget/UNKNOWN_COLUMN'],
      [LEAD_COLUMNS.filter((column) => column !== 'stage').join(','), 'stage/MISSING_COLUMN'],
      [`${LEAD_COLUMNS.join(',')},phone`, 'phone/DUPLICATE_COLUMN'],
      [`${LEAD_COLUMNS.join(',')},`, '#16/EMPTY_COLUMN_NAME'],
    ];

    for (const [header, expected] of cases) {
      const run = expectData<Run>(
        await preview(owner.authUserId, {
          leads: `${header}\r\nrecX,עסק,,,,phone,new,,,,,,,,\r\n`,
          activities: null,
        }),
      );
      expect(run.status, header).toBe('failed');
      expect(verdicts(run.results), header).toEqual([`leads:1:error:${expected}`]);
    }

    const activities = expectData<Run>(
      await preview(owner.authUserId, {
        activities: `${ACTIVITY_COLUMNS.join(',')},duration\r\n`,
      }),
    );
    expect(activities.status).toBe('failed');
    expect(verdicts(activities.results)).toContain('activities:1:error:duration/UNKNOWN_COLUMN');
    expect(await footprint()).toEqual(EMPTY);
  });

  it('refuses a file that is not CSV text — an .xlsx picked by mistake — without a server error', async () => {
    // The admin reads the chosen file as text (`File.text()`), so a workbook
    // arrives as its bytes decoded as UTF-8: a ZIP header full of NULs.
    const workbook = await buildXlsx([LEAD_COLUMNS, ['recX', 'עסק']]);
    const asText = new TextDecoder('utf-8').decode(workbook);

    const refused = await preview(owner.authUserId, { leads: asText, activities: null });
    expect(refused.status).toBe(422);
    expect(errorCode(refused)).toBe('VALIDATION_FAILED');
    // The same for the second file.
    const refusedActivities = await preview(owner.authUserId, { activities: asText });
    expect(refusedActivities.status).toBe(422);
    expect(errorCode(refusedActivities)).toBe('VALIDATION_FAILED');
    expect(await count('lead_import_runs')).toBe(0);
    expect(await footprint()).toEqual(EMPTY);
  });
});

describe('duplicates', () => {
  it('a second export: an unchanged lead is skipped, a changed one updated, a new one created — and the report says which', async () => {
    const first = expectData<Run>(await preview(owner.authUserId));
    expectData(await confirm(owner.authUserId, first.id, { expected_lead_rows: 3 }));
    const afterFirst = await footprint();

    const second = expectData<Run>(
      await preview(owner.authUserId, {
        leads: csv(LEAD_COLUMNS, [
          { ...LEADS[0]!, phone: '052-0000000' },
          LEADS[1]!,
          LEADS[2]!,
          {
            external_id: 'recA4',
            business_name: 'מספרה',
            source: 'other',
            stage: 'new',
            created_at: '2026-09-20T10:00:00+03:00',
          },
        ]),
      }),
    );
    expect(second.summary.leads).toMatchObject({
      total: 4,
      would_create: 1,
      would_update: 1,
      would_skip: 2,
    });
    expect(second.summary.activities).toMatchObject({ would_create: 0, would_skip: 2 });
    expect(verdicts(second.results)).toEqual([
      'leads:2:update:',
      'leads:3:skip:',
      'leads:4:skip:',
      'leads:5:create:',
      'activities:2:skip:',
      'activities:3:skip:',
    ]);
    // A preview is a preview, whatever it plans.
    expect(await footprint()).toEqual(afterFirst);

    const done = expectData<Run>(
      await confirm(owner.authUserId, second.id, { expected_lead_rows: 4 }),
    );
    expect(done.applied).toEqual({ leads_created: 1, leads_updated: 1, activities_created: 0 });
    expect(await count('leads')).toBe(4);
    expect(await count('leads', `external_id = 'recA1' and phone = '052-0000000'`)).toBe(1);
  });

  it('warns about the same files imported twice, refuses to go on without an explicit yes, and audits the yes (DECISIONS.md §40)', async () => {
    const first = expectData<Run>(await preview(owner.authUserId));
    expectData(await confirm(owner.authUserId, first.id, { expected_lead_rows: 3 }));
    const afterFirst = await footprint();

    const again = expectData<Run>(await preview(owner.authUserId));
    expect(again.duplicate_of?.id).toBe(first.id);
    expect(again.duplicate_warning).toMatch(
      /^הקובץ נראה זהה לייבוא מ-\d{2}\/\d{2}\/\d{4} על ידי רונית מנהלת\.$/,
    );

    const refused = await confirm(owner.authUserId, again.id, { expected_lead_rows: 3 });
    expect(refused.status).toBe(409);
    expect(errorCode(refused)).toBe('IMPORT_DUPLICATE_UNCONFIRMED');
    expect(await footprint()).toEqual(afterFirst);
    expect(await runStatus(again.id)).toBe('previewed');

    const done = expectData<Run>(
      await confirm(owner.authUserId, again.id, { expected_lead_rows: 3, confirm_duplicate: true }),
    );
    expect(done.status).toBe('imported');
    expect(done.duplicate_confirmed_by_name).toBe('רונית מנהלת');
    expect(done.duplicate_confirmed_at).not.toBeNull();
    // Nothing created twice: the rows are protected by their external ids.
    expect(done.applied).toEqual({ leads_created: 0, leads_updated: 0, activities_created: 0 });
    expect(await count('leads')).toBe(afterFirst.leads);

    const { rows: audit } = await pool.query<{
      actor_employee_id: string;
      new_value: { duplicate_of_run_id: string; warning: string };
    }>(
      `select actor_employee_id, new_value from public.audit_log
        where action = 'import.duplicate_confirmed' and entity_id = $1`,
      [again.id],
    );
    expect(audit).toEqual([
      {
        actor_employee_id: owner.employeeId,
        new_value: { duplicate_of_run_id: first.id, warning: again.duplicate_warning },
      },
    ]);
  });
});

describe('the import transaction is all or nothing', () => {
  it('writes nothing when a lead in the middle fails, and imports whole on the retry', async () => {
    // Refuses the second of three leads, after the first — its row, its
    // timeline entry and its audit entry — is already written in the transaction.
    await pool.query(`
      create function public.test_refuse_marked_lead() returns trigger
        language plpgsql as $$
      begin
        if new.business_name = 'מסעדת הים' then
          raise exception 'simulated failure in the middle of the import';
        end if;
        return new;
      end $$;
      create trigger test_refuse_marked_lead before insert on public.leads
        for each row execute function public.test_refuse_marked_lead();
    `);
    let runId = '';
    try {
      const run = expectData<Run>(await preview(owner.authUserId));
      runId = run.id;
      const failed = await confirm(owner.authUserId, run.id, { expected_lead_rows: 3 });
      expect(failed.status).toBe(500);
      expect(await footprint()).toEqual(EMPTY);
      expect(await runStatus(run.id)).toBe('previewed');
    } finally {
      await pool.query(`
        drop trigger test_refuse_marked_lead on public.leads;
        drop function public.test_refuse_marked_lead();
      `);
    }

    const done = expectData<Run>(await confirm(owner.authUserId, runId, { expected_lead_rows: 3 }));
    expect(done.applied).toEqual({ leads_created: 3, leads_updated: 0, activities_created: 2 });
  });

  it('writes nothing when the failure comes after every lead is in, and imports on the retry', async () => {
    const run = expectData<Run>(await preview(owner.authUserId));

    // The run marked imported: after every lead, activity and audit entry.
    api.failNextQuery(/set status = 'imported', imported_at = now\(\),\s+summary/);
    const failed = await confirm(owner.authUserId, run.id, { expected_lead_rows: 3 });
    expect(failed.status).toBe(500);
    expect(await footprint()).toEqual(EMPTY);
    expect(await runStatus(run.id)).toBe('previewed');

    expectData(await confirm(owner.authUserId, run.id, { expected_lead_rows: 3 }));
    expect(await count('leads', `external_id is not null`)).toBe(3);
    expect(await count('audit_log', `action = 'lead.imported'`)).toBe(1);
  });
});

describe('who may run it', () => {
  it('refuses every other role at both steps and at the history, and a refusal writes nothing', async () => {
    const run = expectData<Run>(await preview(owner.authUserId));

    for (const actor of [office, senior, technician, accountOwner, siteEmployee]) {
      expect((await preview(actor.authUserId)).status).toBe(403);
      expect((await confirm(actor.authUserId, run.id, { expected_lead_rows: 3 })).status).toBe(403);
      expect((await api.get(`/lead-imports/${run.id}`, { as: actor.authUserId })).status).toBe(403);
      expect((await api.get('/lead-imports', { as: actor.authUserId })).status).toBe(403);
    }

    expect(await count('lead_import_runs')).toBe(1);
    expect(await runStatus(run.id)).toBe('previewed');
    expect(await footprint()).toEqual(EMPTY);
  });

  it('keeps the runs and the imported leads inside Argaman: no customer reads either, by any route', async () => {
    const run = expectData<Run>(await preview(owner.authUserId));
    expectData(await confirm(owner.authUserId, run.id, { expected_lead_rows: 3 }));

    for (const customer of [accountOwner, siteEmployee]) {
      expect(await canReadAny(pool, customer.authUserId, 'lead_import_runs')).toBe(false);
      expect(await canReadAny(pool, customer.authUserId, 'leads')).toBe(false);
      expect(await canReadAny(pool, customer.authUserId, 'lead_activities')).toBe(false);
      expect((await api.get('/leads', { as: customer.authUserId })).status).toBe(403);
    }
    // The runs — whole files of the CRM — are management's alone among the staff.
    for (const staff of [office, senior, technician]) {
      expect(await canReadAny(pool, staff.authUserId, 'lead_import_runs')).toBe(false);
    }
    expect(await canReadAny(pool, owner.authUserId, 'lead_import_runs')).toBe(true);
  });
});

describe('throttling, on both steps', () => {
  const AT = new Date('2026-09-20T08:10:00.000Z');

  async function exhaust(route: string, employeeId: string, at: Date): Promise<void> {
    const policy = RATE_LIMIT_POLICIES[route];
    expect(policy, `${route} should be rate limited`).toBeDefined();
    await pool.query(
      `insert into public.rate_limit_counters (bucket, subject, window_start, request_count)
       values ($1, $2, $3::timestamptz, $4)
       on conflict (bucket, subject, window_start)
       do update set request_count = excluded.request_count`,
      [
        policy!.bucket,
        `employee:${employeeId}`,
        windowStart(at, policy!.windowSeconds).toISOString(),
        policy!.limit,
      ],
    );
  }

  it('refuses a preview over the allowance and records no run', async () => {
    await exhaust('POST /lead-imports', owner.employeeId, AT);

    const refused = await preview(owner.authUserId, {}, AT);
    expect(refused.status).toBe(429);
    expect(errorCode(refused)).toBe('RATE_LIMITED');
    expect(Number(refused.headers?.['Retry-After'])).toBeGreaterThan(0);
    expect(await count('lead_import_runs')).toBe(0);
  });

  it('refuses a confirmation over the allowance, writes nothing, and confirms in the next window', async () => {
    const run = expectData<Run>(await preview(owner.authUserId, {}, AT));
    await exhaust('POST /lead-imports/:id/confirm', owner.employeeId, AT);

    const refused = await confirm(owner.authUserId, run.id, { expected_lead_rows: 3 }, AT);
    expect(refused.status).toBe(429);
    expect(await footprint()).toEqual(EMPTY);
    expect(await runStatus(run.id)).toBe('previewed');

    const nextHour = new Date(AT.getTime() + 60 * 60 * 1000);
    expectData(await confirm(owner.authUserId, run.id, { expected_lead_rows: 3 }, nextHour));
    expect(await count('leads', `external_id is not null`)).toBe(3);
  });
});

describe('the size limit', () => {
  /** A leads file of about `targetChars` characters, in rows of long notes. */
  function leadsOfSize(targetChars: number): { text: string; rows: number } {
    const header = `${LEAD_COLUMNS.join(',')}\r\n`;
    const lines: string[] = [];
    let length = header.length;
    for (let index = 1; ; index += 1) {
      const notes = `הערה ${String(index)} `.padEnd(3900, 'אבגדהוזחטיכלמנסעפצקרשת ');
      const line = `${csv(LEAD_COLUMNS, [
        {
          external_id: `recBIG${String(index).padStart(6, '0')}`,
          business_name: `עסק ${String(index)}`,
          source: 'other',
          stage: 'new',
          notes,
          created_at: '2026-09-01T08:00:00Z',
        },
      ])
        .split('\r\n')
        .slice(1, 2)
        .join('')}\r\n`;
      if (length + line.length > targetChars) break;
      lines.push(line);
      length += line.length;
    }
    return { text: header + lines.join(''), rows: lines.length };
  }

  it(
    'takes a file just under the limit through the whole cycle',
    { timeout: 240_000 },
    async () => {
      const { text, rows } = leadsOfSize(MAX_IMPORT_CSV_CHARS);
      expect(text.length).toBeLessThanOrEqual(MAX_IMPORT_CSV_CHARS);
      expect(text.length).toBeGreaterThan(MAX_IMPORT_CSV_CHARS - 4000);

      const run = expectData<Run>(
        await preview(owner.authUserId, { leads: text, activities: null }),
      );
      expect(run.summary.leads).toMatchObject({ total: rows, valid: rows, would_create: rows });
      expect(await footprint()).toEqual(EMPTY);

      const done = expectData<Run>(
        await confirm(owner.authUserId, run.id, { expected_lead_rows: rows }),
      );
      expect(done.applied?.leads_created).toBe(rows);
      expect(await count('leads', `external_id like 'recBIG%'`)).toBe(rows);
    },
  );

  it('refuses a file one character over the limit and records no run', async () => {
    const over = `${LEAD_COLUMNS.join(',')}\r\n`.padEnd(MAX_IMPORT_CSV_CHARS + 1, ' ');
    expect(over.length).toBe(MAX_IMPORT_CSV_CHARS + 1);

    const refused = await preview(owner.authUserId, { leads: over, activities: null });
    expect(refused.status).toBe(422);
    expect(errorCode(refused)).toBe('VALIDATION_FAILED');

    const refusedActivities = await preview(owner.authUserId, {
      activities: `${ACTIVITY_COLUMNS.join(',')}\r\n`.padEnd(MAX_IMPORT_CSV_CHARS + 1, ' '),
    });
    expect(errorCode(refusedActivities)).toBe('VALIDATION_FAILED');
    expect(await count('lead_import_runs')).toBe(0);
  });
});
