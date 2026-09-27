import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { RATE_LIMIT_POLICIES, windowStart } from '@argaman/server-core';
import { MAX_UPLOAD_BYTES } from '@argaman/shared-types';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { ApiCall, TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  truncateAll,
} from '../helpers/factories.ts';
import { canReadAny } from '../helpers/rls.ts';
import { buildXlsx, buildZip, isoDateToExcelSerial } from '../helpers/xlsx-writer.ts';
import type { Cell } from '../helpers/xlsx-writer.ts';

/**
 * The expense import, the whole cycle, as a release gate (item 22).
 *
 * Doc 2 section 12, frozen: "Upload → Parse → Validate → Preview → Errors →
 * User Confirmation → Import Transaction → Result Report", and never straight
 * into the production tables. Every case below walks a real `.xlsx` — built
 * byte by byte by the test writer, deflated the way Excel deflates — through
 * the real router and handlers into a real PostgreSQL with every migration
 * and every policy applied. The database is the embedded one this suite
 * starts for itself (`tests/helpers/global-database-setup.ts`), refused by
 * `assertDisposableDatabase` if it were ever anything else; Staging is never
 * touched. The one stand-in is the object store, recorded rather than
 * contacted (`tests/helpers/api.ts`), so the bytes a stage reads are the bytes
 * the test put there.
 *
 * What each stage must show is asserted at that stage, and after every stage
 * short of the confirmation the tables are counted again: nothing written
 * until a person has seen the preview and said yes to it.
 */

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const HEADER: Cell[] = ['קטגוריה', 'תאריך', 'סכום', 'תיאור'];

interface StartResult {
  batch_id: string;
  status: string;
  upload_path: string;
  upload_url: string | null;
}

interface RowErrorShape {
  row: number;
  column: string;
  code: string;
  message: string;
}

interface ParseResult {
  batch_id: string;
  status: string;
  row_count: number;
  error_count: number;
  errors: RowErrorShape[];
  duplicate_of: { id: string } | null;
  duplicate_warning: string | null;
}

interface PreviewResult extends ParseResult {
  total_amount: string;
  rows: {
    row: number;
    category_id: string;
    category_name: string;
    date: string;
    amount: string;
    description: string | null;
  }[];
}

interface ReportResult {
  batch_id: string;
  status: string;
  rows_imported: number;
  rows_rejected: number;
  total_amount: string;
  confirmed_by_employee_id: string;
}

interface BatchResult {
  id: string;
  status: string;
  original_file_name: string | null;
  row_count: number | null;
  error_report: { errors: RowErrorShape[] } | null;
  confirmed_at: string | null;
  imported_at: string | null;
  duplicate_of: { id: string } | null;
  duplicate_confirmed_at: string | null;
  duplicate_confirmed_by_name: string | null;
}

let pool: Pool;
let api: TestApi;

let owner: { employeeId: string; authUserId: string };
let office: { employeeId: string; authUserId: string };
let senior: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };
let siteEmployee: { customerUserId: string; authUserId: string };
let fuelId: string;

const serial = isoDateToExcelSerial;

beforeAll(() => {
  pool = createPool(inject('databaseUrl'));
  api = createTestApi(pool);
});

afterAll(async () => {
  await pool.end();
});

beforeEach(async () => {
  await truncateAll(pool);
  api.storage.objects.clear();
  api.storage.uploads.length = 0;

  owner = await createEmployee(pool, 'owner_admin', { fullName: 'רונית מנהלת' });
  office = await createEmployee(pool, 'office_staff');
  senior = await createEmployee(pool, 'senior_technician');
  technician = await createEmployee(pool, 'technician');

  const customerId = await createCustomer(pool, 'מאפיית הבוקר');
  const siteId = await createSite(pool, customerId, 'סניף מרכז');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');
  siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
    siteIds: [siteId],
  });

  const { rows } = await pool.query<{ id: string }>(
    `insert into public.expense_categories (name) values ('דלק'), ('שכירות') returning id`,
  );
  fuelId = rows[0]!.id;
});

// ---------------------------------------------------------------------------
// The stages, as a client calls them
// ---------------------------------------------------------------------------

function start(
  as: string,
  options: { fileName?: string; mime?: string; size?: number; now?: Date } = {},
): Promise<ApiCall> {
  return api.post(
    '/expenses/import',
    {
      file_name: options.fileName ?? 'הוצאות ספטמבר.xlsx',
      declared_mime_type: options.mime ?? XLSX_MIME,
      file_size_bytes: options.size ?? 4096,
    },
    { as, ...(options.now === undefined ? {} : { now: options.now }) },
  );
}

/** What the signed upload would have put in the bucket. */
function put(uploadPath: string, bytes: Uint8Array): void {
  api.storage.objects.set(`expense-imports/${uploadPath}`, bytes);
}

function parse(as: string, batchId: string, now?: Date): Promise<ApiCall> {
  return api.post(`/expenses/import/${batchId}/parse`, {}, { as, ...(now ? { now } : {}) });
}

function preview(as: string, batchId: string, now?: Date): Promise<ApiCall> {
  return api.post(`/expenses/import/${batchId}/preview`, {}, { as, ...(now ? { now } : {}) });
}

function confirm(
  as: string,
  batchId: string,
  body: { expected_row_count: number; confirm_duplicate?: boolean },
  now?: Date,
): Promise<ApiCall> {
  return api.post(`/expenses/import/${batchId}/confirm`, body, { as, ...(now ? { now } : {}) });
}

/** Upload and parse, as the owner. */
async function uploadAndParse(
  bytes: Uint8Array,
  options: { fileName?: string; mime?: string; size?: number } = {},
): Promise<{ batchId: string; parsed: ApiCall }> {
  const started = expectData<StartResult>(await start(owner.authUserId, options));
  put(started.upload_path, bytes);
  return { batchId: started.batch_id, parsed: await parse(owner.authUserId, started.batch_id) };
}

/** Upload, parse and preview, as the owner. */
async function uploadToPreview(
  bytes: Uint8Array,
  options: { fileName?: string } = {},
): Promise<{ batchId: string; preview: PreviewResult }> {
  const { batchId, parsed } = await uploadAndParse(bytes, options);
  expect(expectData<ParseResult>(parsed).status).toBe('validated');
  return {
    batchId,
    preview: expectData<PreviewResult>(await preview(owner.authUserId, batchId)),
  };
}

async function count(table: string, where = 'true', params: unknown[] = []): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `select count(*)::int as n from public.${table} where ${where}`,
    params,
  );
  return rows[0]!.n;
}

async function batchStatus(batchId: string): Promise<string> {
  const { rows } = await pool.query<{ status: string }>(
    `select status::text as status from public.excel_import_batches where id = $1`,
    [batchId],
  );
  return rows[0]!.status;
}

/** Everything an import could have written, in one look. */
async function footprint(): Promise<{ expenses: number; imported: number; audit: number }> {
  return {
    expenses: await count('expenses'),
    imported: await count('expenses', `source = 'excel_import'`),
    audit: await count('audit_log', `action in ('expense.imported', 'import.duplicate_confirmed')`),
  };
}

const GOOD_ROWS: Cell[][] = [
  HEADER,
  ['דלק', serial('2026-09-01'), 250.4, 'תדלוק רכב שירות'],
  // Typed as text the way the office types it: an ISO date, a shekel sign
  // and a thousands separator.
  ['שכירות', '2026-09-01', '₪ 7,500', 'שכירות מחסן'],
  ['דלק', serial('2026-09-15'), 199.99, null],
];

async function recordByHand(amount: string, description: string): Promise<void> {
  expectData(
    await api.post(
      '/expenses',
      { category_id: fuelId, date: '2026-09-01', amount, description },
      { as: owner.authUserId },
    ),
  );
}

// ---------------------------------------------------------------------------

describe('the whole cycle on a real workbook', () => {
  it('uploads, parses, validates, previews, waits for a yes, imports in one transaction and reports', async () => {
    // Somebody already recorded one expense by hand; the import must not touch it.
    await recordByHand('80.00', 'חניה');
    const before = await footprint();
    expect(before).toEqual({ expenses: 1, imported: 0, audit: 0 });

    // Upload: a batch and a key the server chose, nothing else.
    const started = expectData<StartResult>(await start(owner.authUserId));
    expect(started.status).toBe('uploaded');
    expect(started.upload_path).toBe(`batches/${started.batch_id}.xlsx`);
    expect(api.storage.uploads).toEqual([
      { bucket: 'expense-imports', key: started.upload_path, contentType: XLSX_MIME },
    ]);
    expect(await footprint()).toEqual(before);

    put(started.upload_path, await buildXlsx(GOOD_ROWS));

    // Parse and validate: every row read, no error, still nothing written.
    const parsed = expectData<ParseResult>(await parse(owner.authUserId, started.batch_id));
    expect(parsed).toMatchObject({
      status: 'validated',
      row_count: 3,
      error_count: 0,
      errors: [],
      duplicate_of: null,
      duplicate_warning: null,
    });
    expect(await footprint()).toEqual(before);

    // Preview: exactly what would be written, and what it adds up to.
    const shown = expectData<PreviewResult>(await preview(owner.authUserId, started.batch_id));
    expect(shown.status).toBe('previewed');
    expect(shown.total_amount).toBe('7950.39');
    expect(
      shown.rows.map((row) => [row.row, row.category_name, row.date, row.amount, row.description]),
    ).toEqual([
      [2, 'דלק', '2026-09-01', '250.40', 'תדלוק רכב שירות'],
      [3, 'שכירות', '2026-09-01', '7500.00', 'שכירות מחסן'],
      [4, 'דלק', '2026-09-15', '199.99', null],
    ]);
    expect(await footprint()).toEqual(before);
    expect(await batchStatus(started.batch_id)).toBe('previewed');

    // Confirmation, naming the preview it agrees with; the transaction; the report.
    const report = expectData<ReportResult>(
      await confirm(owner.authUserId, started.batch_id, { expected_row_count: 3 }),
    );
    expect(report).toEqual({
      batch_id: started.batch_id,
      status: 'imported',
      rows_imported: 3,
      rows_rejected: 0,
      total_amount: '7950.39',
      confirmed_by_employee_id: owner.employeeId,
    });

    const { rows: written } = await pool.query<{
      amount: string;
      date: string;
      description: string | null;
      import_batch_id: string;
      recorded_by_employee_id: string;
    }>(
      `select amount::text as amount, date::text as date, description, import_batch_id,
              recorded_by_employee_id
         from public.expenses where source = 'excel_import' order by amount::numeric`,
    );
    expect(written).toEqual([
      {
        amount: '199.99',
        date: '2026-09-15',
        description: null,
        import_batch_id: started.batch_id,
        recorded_by_employee_id: owner.employeeId,
      },
      {
        amount: '250.40',
        date: '2026-09-01',
        description: 'תדלוק רכב שירות',
        import_batch_id: started.batch_id,
        recorded_by_employee_id: owner.employeeId,
      },
      {
        amount: '7500.00',
        date: '2026-09-01',
        description: 'שכירות מחסן',
        import_batch_id: started.batch_id,
        recorded_by_employee_id: owner.employeeId,
      },
    ]);
    expect(await count('expenses', `source = 'manual'`)).toBe(1);

    // The result report stays: on the batch, in the history, and in the audit log.
    const batch = expectData<BatchResult>(
      await api.get(`/expenses/import/${started.batch_id}`, { as: owner.authUserId }),
    );
    expect(batch).toMatchObject({
      status: 'imported',
      original_file_name: 'הוצאות ספטמבר.xlsx',
      row_count: 3,
      error_report: null,
    });
    expect(batch.confirmed_at).not.toBeNull();
    expect(batch.imported_at).not.toBeNull();

    const history = expectData<{ items: { id: string; status: string }[] }>(
      await api.get('/expenses/imports', { as: owner.authUserId }),
    );
    expect(history.items).toEqual([expect.objectContaining({ id: started.batch_id })]);

    const { rows: audit } = await pool.query<{ new_value: Record<string, unknown> }>(
      `select new_value from public.audit_log
        where action = 'expense.imported' and entity_id = $1`,
      [started.batch_id],
    );
    expect(audit).toEqual([
      {
        new_value: {
          original_file_name: 'הוצאות ספטמבר.xlsx',
          rows_imported: 3,
          total_amount: '7950.39',
        },
      },
    ]);
  });
});

describe('a file with wrong rows', () => {
  it('names every wrong row and column at validation, keeps the list, and imports none of the file', async () => {
    const before = await footprint();
    const { batchId, parsed } = await uploadAndParse(
      await buildXlsx([
        HEADER,
        ['דלק', '2026-02-30', 10, 'אין כזה תאריך'],
        ['דלק', '03/04/2026', 10, 'תאריך שאפשר לקרוא בשתי דרכים'],
        ['דלק', serial('2026-09-01'), 'שתים עשרה', 'סכום במילים'],
        ['דלק', serial('2026-09-01'), -40, 'סכום שלילי'],
        ['דלק', serial('2026-09-01'), 12.345, 'שלוש ספרות אחרי הנקודה'],
        [null, serial('2026-09-01'), 10, 'בלי קטגוריה'],
        ['דלק', null, 10, 'בלי תאריך'],
        ['דלק', serial('2026-09-01'), null, 'בלי סכום'],
        ['ציוד משרדי', serial('2026-09-01'), 10, 'קטגוריה שלא קיימת'],
        ['שכירות', serial('2026-09-01'), 100, 'שורה תקינה'],
      ]),
    );

    const result = expectData<ParseResult>(parsed);
    expect(result.status).toBe('failed');
    expect(result.row_count).toBe(1);
    const named = result.errors.map((error) => [error.row, error.column, error.code]);
    expect(named).toEqual([
      [2, 'date', 'INVALID_DATE'],
      [3, 'date', 'INVALID_DATE'],
      [4, 'amount', 'INVALID_AMOUNT'],
      [5, 'amount', 'INVALID_AMOUNT'],
      [6, 'amount', 'INVALID_AMOUNT'],
      [7, 'category', 'REQUIRED'],
      [8, 'date', 'INVALID_DATE'],
      [9, 'amount', 'INVALID_AMOUNT'],
      [10, 'category', 'UNKNOWN_CATEGORY'],
    ]);
    expect(result.errors.every((error) => error.message.length > 0)).toBe(true);
    expect(result.error_count).toBe(9);

    // The list is kept on the batch, for the screen that shows it later.
    const batch = expectData<BatchResult>(
      await api.get(`/expenses/import/${batchId}`, { as: owner.authUserId }),
    );
    expect(batch.status).toBe('failed');
    expect(batch.error_report?.errors.map((error) => [error.row, error.code])).toEqual(
      named.map(([row, , code]) => [row, code]),
    );

    // No preview, no confirmation, nothing written — not even the good row.
    expect(errorCode(await preview(owner.authUserId, batchId))).toBe('INVALID_STATUS_TRANSITION');
    expect(errorCode(await confirm(owner.authUserId, batchId, { expected_row_count: 1 }))).toBe(
      'INVALID_STATUS_TRANSITION',
    );
    expect(await footprint()).toEqual(before);
  });

  it('refuses an amount the ledger cannot hold at validation, not with a failure at the confirmation', async () => {
    // expenses.amount is numeric(12, 2): ten digits before the point. The
    // manual form refuses more ("הסכום גדול מדי", moneySchema); a workbook
    // must be refused the same way, on its row, before anyone confirms it.
    const { batchId, parsed } = await uploadAndParse(
      await buildXlsx([
        HEADER,
        ['דלק', serial('2026-09-01'), 9999999999.99, 'הגדול ביותר שנכנס'],
        ['דלק', serial('2026-09-01'), 10000000000, 'גדול מדי'],
      ]),
    );

    const result = expectData<ParseResult>(parsed);
    expect(result.errors.map((error) => [error.row, error.column, error.code])).toEqual([
      [3, 'amount', 'INVALID_AMOUNT'],
    ]);
    expect(result.status).toBe('failed');
    expect(await batchStatus(batchId)).toBe('failed');
    expect(await count('expenses')).toBe(0);
  });

  it('refuses a description longer than the one the form accepts', async () => {
    // The manual entry takes up to 1,000 characters (createExpenseSchema); an
    // imported row that could not be corrected through the same form would
    // be a row nobody can fix.
    const { parsed } = await uploadAndParse(
      await buildXlsx([
        HEADER,
        ['דלק', serial('2026-09-01'), 10, 'א'.repeat(1000)],
        ['דלק', serial('2026-09-01'), 10, 'א'.repeat(1001)],
      ]),
    );

    const result = expectData<ParseResult>(parsed);
    expect(result.errors.map((error) => [error.row, error.column, error.code])).toEqual([
      [3, 'description', 'TOO_LONG'],
    ]);
    expect(await count('expenses')).toBe(0);
  });

  it('refuses a header without a required column, and says which', async () => {
    const { parsed } = await uploadAndParse(
      await buildXlsx([
        ['קטגוריה', 'תאריך', 'סכום בשקלים', 'תיאור'],
        ['דלק', serial('2026-09-01'), 10, 'תדלוק'],
      ]),
    );

    const result = expectData<ParseResult>(parsed);
    expect(result.status).toBe('failed');
    expect(result.errors.map((error) => [error.row, error.column, error.code])).toEqual([
      [1, 'amount', 'MISSING_COLUMN'],
    ]);
    expect(await count('expenses')).toBe(0);
  });

  it('reads the four known columns and ignores an extra one, which is not imported anywhere', async () => {
    // Recorded as the behaviour today, because nothing in the documents says
    // otherwise: the expense sheet has no contract that forbids extra columns
    // (the lead import's has, TEMP_CRM_IMPORT_CONTRACT.md §7.3).
    const { preview: shown } = await uploadToPreview(
      await buildXlsx([
        [...HEADER, 'מע״מ'],
        ['דלק', serial('2026-09-01'), 117, 'תדלוק', 17],
      ]),
    );

    expect(shown.rows).toEqual([expect.objectContaining({ amount: '117.00', row: 2 })]);
    expect(shown.errors).toEqual([]);
  });
});

describe('duplicates', () => {
  it('imports two identical rows in one file as two expenses, as the preview shows them', async () => {
    // Nothing in the documents makes two identical rows an error: two equal
    // fuel receipts on one day are an ordinary month. Recorded as today's
    // behaviour; see the report for the decision this leaves open.
    const { batchId, preview: shown } = await uploadToPreview(
      await buildXlsx([
        HEADER,
        ['דלק', serial('2026-09-01'), 200, 'תדלוק'],
        ['דלק', serial('2026-09-01'), 200, 'תדלוק'],
      ]),
    );
    expect(shown.rows.map((row) => row.row)).toEqual([2, 3]);
    expect(shown.total_amount).toBe('400.00');

    expectData(await confirm(owner.authUserId, batchId, { expected_row_count: 2 }));
    expect(await count('expenses', `source = 'excel_import'`)).toBe(2);
  });

  it('imports a row equal to one already recorded by hand beside it, never over it', async () => {
    await recordByHand('200.00', 'תדלוק');
    const { batchId } = await uploadToPreview(
      await buildXlsx([HEADER, ['דלק', serial('2026-09-01'), 200, 'תדלוק']]),
    );

    expectData(await confirm(owner.authUserId, batchId, { expected_row_count: 1 }));
    const { rows } = await pool.query<{ source: string }>(
      `select source::text as source from public.expenses order by source`,
    );
    expect(rows.map((row) => row.source)).toEqual(['excel_import', 'manual']);
  });

  it('warns about the same file imported twice, refuses to go on without an explicit yes, and audits the yes (DECISIONS.md §40)', async () => {
    const bytes = await buildXlsx(GOOD_ROWS);
    const first = await uploadToPreview(bytes);
    expectData(await confirm(owner.authUserId, first.batchId, { expected_row_count: 3 }));
    const afterFirst = await footprint();

    // The same bytes under another name: the fingerprint is of the bytes.
    const { batchId, parsed } = await uploadAndParse(bytes, { fileName: 'עותק.xlsx' });
    const warned = expectData<ParseResult>(parsed);
    expect(warned.status).toBe('validated');
    expect(warned.duplicate_of?.id).toBe(first.batchId);
    expect(warned.duplicate_warning).toMatch(
      /^הקובץ נראה זהה לייבוא מ-\d{2}\/\d{2}\/\d{4} על ידי רונית מנהלת\.$/,
    );
    const shown = expectData<PreviewResult>(await preview(owner.authUserId, batchId));
    expect(shown.duplicate_warning).toBe(warned.duplicate_warning);

    // A plain confirmation is refused, and refusing writes nothing.
    const refused = await confirm(owner.authUserId, batchId, { expected_row_count: 3 });
    expect(refused.status).toBe(409);
    expect(errorCode(refused)).toBe('IMPORT_DUPLICATE_UNCONFIRMED');
    expect(await footprint()).toEqual(afterFirst);
    expect(await batchStatus(batchId)).toBe('previewed');

    // The explicit override: imported, and who said yes is on the batch and in the audit.
    expectData(
      await confirm(owner.authUserId, batchId, { expected_row_count: 3, confirm_duplicate: true }),
    );
    expect(await count('expenses', `source = 'excel_import'`)).toBe(6);
    const batch = expectData<BatchResult>(
      await api.get(`/expenses/import/${batchId}`, { as: owner.authUserId }),
    );
    expect(batch.duplicate_confirmed_by_name).toBe('רונית מנהלת');
    expect(batch.duplicate_confirmed_at).not.toBeNull();

    const { rows: audit } = await pool.query<{
      actor_employee_id: string;
      new_value: { duplicate_of_batch_id: string; warning: string };
    }>(
      `select actor_employee_id, new_value from public.audit_log
        where action = 'import.duplicate_confirmed' and entity_id = $1`,
      [batchId],
    );
    expect(audit).toEqual([
      {
        actor_employee_id: owner.employeeId,
        new_value: { duplicate_of_batch_id: first.batchId, warning: warned.duplicate_warning },
      },
    ]);
  });
});

describe('the import transaction is all or nothing', () => {
  it('writes nothing when a row in the middle fails, and the same batch imports whole on the retry', async () => {
    // A trigger that refuses one specific row: the second of three. The first
    // row is already inserted inside the transaction when the second fails.
    await pool.query(`
      create function public.test_refuse_marked_expense() returns trigger
        language plpgsql as $$
      begin
        if new.description = 'נכשל באמצע' then
          raise exception 'simulated failure in the middle of the import';
        end if;
        return new;
      end $$;
      create trigger test_refuse_marked_expense before insert on public.expenses
        for each row execute function public.test_refuse_marked_expense();
    `);
    try {
      const { batchId } = await uploadToPreview(
        await buildXlsx([
          HEADER,
          ['דלק', serial('2026-09-01'), 10, 'ראשונה'],
          ['דלק', serial('2026-09-02'), 20, 'נכשל באמצע'],
          ['דלק', serial('2026-09-03'), 30, 'שלישית'],
        ]),
      );

      const failed = await confirm(owner.authUserId, batchId, { expected_row_count: 3 });
      expect(failed.status).toBe(500);
      expect(await footprint()).toEqual({ expenses: 0, imported: 0, audit: 0 });
      // The confirmation's own status change rolled back with the rows.
      expect(await batchStatus(batchId)).toBe('previewed');
    } finally {
      await pool.query(`
        drop trigger test_refuse_marked_expense on public.expenses;
        drop function public.test_refuse_marked_expense();
      `);
    }
  });

  it('writes nothing when the failure comes after every row is in, and imports on the retry', async () => {
    const { batchId } = await uploadToPreview(await buildXlsx(GOOD_ROWS));

    // The last statement of the transaction: the batch marked imported, after
    // all three rows were inserted.
    api.failNextQuery(/set status = 'imported', imported_at = now\(\), row_count/);
    const failed = await confirm(owner.authUserId, batchId, { expected_row_count: 3 });
    expect(failed.status).toBe(500);
    expect(await footprint()).toEqual({ expenses: 0, imported: 0, audit: 0 });
    expect(await batchStatus(batchId)).toBe('previewed');

    const retried = expectData<ReportResult>(
      await confirm(owner.authUserId, batchId, { expected_row_count: 3 }),
    );
    expect(retried.rows_imported).toBe(3);
    expect(await footprint()).toEqual({ expenses: 3, imported: 3, audit: 1 });
  });
});

describe('who may run it', () => {
  it('refuses every other role at every stage, and a refusal writes nothing', async () => {
    const { batchId: validated } = await uploadAndParse(await buildXlsx(GOOD_ROWS));
    const { batchId: previewed } = await uploadToPreview(await buildXlsx(GOOD_ROWS));
    const batchesBefore = await count('excel_import_batches');

    for (const actor of [office, senior, technician, accountOwner, siteEmployee]) {
      expect((await start(actor.authUserId)).status).toBe(403);
      expect((await parse(actor.authUserId, validated)).status).toBe(403);
      expect((await preview(actor.authUserId, validated)).status).toBe(403);
      expect((await confirm(actor.authUserId, previewed, { expected_row_count: 3 })).status).toBe(
        403,
      );
      expect(
        (await api.get(`/expenses/import/${previewed}`, { as: actor.authUserId })).status,
      ).toBe(403);
      expect((await api.get('/expenses/imports', { as: actor.authUserId })).status).toBe(403);
    }

    expect(await count('excel_import_batches')).toBe(batchesBefore);
    expect(await batchStatus(validated)).toBe('validated');
    expect(await batchStatus(previewed)).toBe('previewed');
    expect(await footprint()).toEqual({ expenses: 0, imported: 0, audit: 0 });
  });

  it('keeps the batches and the imported rows inside Argaman: no customer reads either, by any route', async () => {
    const { batchId } = await uploadToPreview(await buildXlsx(GOOD_ROWS));
    expectData(await confirm(owner.authUserId, batchId, { expected_row_count: 3 }));

    // Straight at the database, as a signed-in client would ask PostgREST.
    for (const customer of [accountOwner, siteEmployee]) {
      expect(await canReadAny(pool, customer.authUserId, 'excel_import_batches')).toBe(false);
      expect(await canReadAny(pool, customer.authUserId, 'expenses')).toBe(false);
      expect((await api.get('/expenses', { as: customer.authUserId })).status).toBe(403);
    }
    // The batches are the owner's alone among the staff too (the import row
    // of the matrix, DECISIONS.md §41).
    for (const staff of [office, senior, technician]) {
      expect(await canReadAny(pool, staff.authUserId, 'excel_import_batches')).toBe(false);
    }
    expect(await canReadAny(pool, owner.authUserId, 'excel_import_batches')).toBe(true);
  });
});

describe('throttling, on every step', () => {
  const AT = new Date('2026-09-20T08:10:00.000Z');

  /** Fills an actor's allowance for a bucket in the window `at` falls in. */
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

  it('refuses an upload over the allowance and registers no batch', async () => {
    await exhaust('POST /expenses/import', owner.employeeId, AT);

    const refused = await start(owner.authUserId, { now: AT });
    expect(refused.status).toBe(429);
    expect(errorCode(refused)).toBe('RATE_LIMITED');
    expect(Number(refused.headers?.['Retry-After'])).toBeGreaterThan(0);
    expect(await count('excel_import_batches')).toBe(0);
    expect(api.storage.uploads).toEqual([]);
  });

  it('refuses a parse over the allowance and leaves the batch where it was', async () => {
    const started = expectData<StartResult>(await start(owner.authUserId, { now: AT }));
    put(started.upload_path, await buildXlsx(GOOD_ROWS));
    await exhaust('POST /expenses/import/:id/parse', owner.employeeId, AT);

    expect(errorCode(await parse(owner.authUserId, started.batch_id, AT))).toBe('RATE_LIMITED');
    expect(await batchStatus(started.batch_id)).toBe('uploaded');
  });

  it('refuses a preview over the allowance and leaves the batch unpreviewed', async () => {
    const started = expectData<StartResult>(await start(owner.authUserId, { now: AT }));
    put(started.upload_path, await buildXlsx(GOOD_ROWS));
    expectData(await parse(owner.authUserId, started.batch_id, AT));
    await exhaust('POST /expenses/import/:id/preview', owner.employeeId, AT);

    expect(errorCode(await preview(owner.authUserId, started.batch_id, AT))).toBe('RATE_LIMITED');
    expect(await batchStatus(started.batch_id)).toBe('validated');
  });

  it('refuses a confirmation over the allowance, writes nothing, and confirms in the next window', async () => {
    const { batchId } = await uploadToPreview(await buildXlsx(GOOD_ROWS));
    await exhaust('POST /expenses/import/:id/confirm', owner.employeeId, AT);

    const refused = await confirm(owner.authUserId, batchId, { expected_row_count: 3 }, AT);
    expect(refused.status).toBe(429);
    expect(await footprint()).toEqual({ expenses: 0, imported: 0, audit: 0 });
    expect(await batchStatus(batchId)).toBe('previewed');

    const nextHour = new Date(AT.getTime() + 60 * 60 * 1000);
    expectData(await confirm(owner.authUserId, batchId, { expected_row_count: 3 }, nextHour));
    expect(await count('expenses', `source = 'excel_import'`)).toBe(3);
  });
});

describe('what the upload really is', () => {
  const PNG = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  ]);

  async function refusedAsUnreadable(
    bytes: Uint8Array,
    options: { fileName?: string; mime?: string } = {},
  ): Promise<RowErrorShape[]> {
    const { batchId, parsed } = await uploadAndParse(bytes, options);
    const result = expectData<ParseResult>(parsed);
    expect(result.status).toBe('failed');
    expect(await batchStatus(batchId)).toBe('failed');
    expect(await count('expenses')).toBe(0);
    return result.errors;
  }

  it('refuses a picture renamed .xlsx, by its bytes rather than its name', async () => {
    expect(await refusedAsUnreadable(PNG)).toEqual([
      expect.objectContaining({
        row: 0,
        column: 'file',
        code: 'UNREADABLE',
        message: 'הקובץ אינו קובץ Excel תקין.',
      }),
    ]);
  });

  it('refuses a PDF and a CSV renamed .xlsx the same way', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
    const text = new TextEncoder().encode('קטגוריה,תאריך,סכום\nדלק,2026-09-01,10\n');
    for (const bytes of [pdf, text]) {
      expect((await refusedAsUnreadable(bytes)).map((error) => error.code)).toEqual(['UNREADABLE']);
    }
  });

  it('refuses a ZIP that is not a workbook, renamed .xlsx', async () => {
    const zip = await buildZip([{ name: 'readme.txt', content: 'not a workbook' }]);
    expect((await refusedAsUnreadable(zip)).map((error) => error.code)).toEqual(['UNREADABLE']);
  });

  it('refuses the old binary .xls by name', async () => {
    const compound = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0]);
    const errors = await refusedAsUnreadable(compound, {
      fileName: 'ישן.xls',
      mime: 'application/vnd.ms-excel',
    });
    expect(errors.map((error) => error.code)).toEqual(['UNREADABLE']);
    expect(errors[0]!.message).toContain('xls');
  });

  it('refuses a binary file renamed .csv as unreadable, not as a sheet with the wrong columns', async () => {
    const errors = await refusedAsUnreadable(PNG, { fileName: 'הוצאות.csv', mime: 'text/csv' });
    expect(errors.map((error) => [error.column, error.code])).toEqual([['file', 'UNREADABLE']]);
  });

  it('refuses a sheet with a NUL character in a cell instead of failing on it later', async () => {
    // A NUL cannot be stored in a PostgreSQL text or jsonb value; reaching the
    // database it would turn a file error into a server error.
    const bytes = new TextEncoder().encode(
      'קטגוריה,תאריך,סכום,תיאור\nדלק\u0000,2026-09-01,10,תדלוק\n',
    );
    const errors = await refusedAsUnreadable(bytes, { fileName: 'הוצאות.csv', mime: 'text/csv' });
    expect(errors.map((error) => error.code)).toEqual(['UNREADABLE']);
  });

  it('refuses a declared type outside the allow-list before registering anything', async () => {
    const refused = await start(owner.authUserId, { fileName: 'תמונה.png', mime: 'image/png' });
    expect(errorCode(refused)).toBe('VALIDATION_FAILED');
    expect(await count('excel_import_batches')).toBe(0);
  });
});

describe('the size limit', () => {
  /**
   * A real workbook of `rows` expense rows, padded to about `targetBytes` with
   * a part the reader never opens — the way a pasted picture makes a real
   * workbook large. Random base64 barely compresses, so the size lands where
   * it is aimed; the loop corrects the estimate if it does not.
   */
  async function workbookOfSize(rows: number, targetBytes: number): Promise<Uint8Array> {
    const sheet: Cell[][] = [HEADER];
    for (let index = 0; index < rows; index += 1) {
      sheet.push([
        index % 2 === 0 ? 'דלק' : 'שכירות',
        serial('2026-09-01') + (index % 28),
        (index % 500) + 0.5,
        `שורה ${String(index + 2)}`,
      ]);
    }
    const bare = await buildXlsx(sheet);
    let padding = Math.max(0, Math.floor((targetBytes - bare.length) / 0.76));
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const bytes = await buildXlsx(sheet, {
        extraParts: [
          {
            name: 'xl/media/image1.png',
            content: randomBytes(Math.ceil((padding * 3) / 4)).toString('base64'),
          },
        ],
      });
      const miss = targetBytes - bytes.length;
      if (Math.abs(miss) <= 64 * 1024) return bytes;
      padding = Math.max(0, Math.floor(padding + miss / 0.76));
    }
    throw new Error(`could not build a workbook of about ${String(targetBytes)} bytes`);
  }

  it(
    'takes a workbook just under the limit through the whole cycle',
    { timeout: 180_000 },
    async () => {
      const bytes = await workbookOfSize(2000, MAX_UPLOAD_BYTES - 256 * 1024);
      expect(bytes.length).toBeLessThanOrEqual(MAX_UPLOAD_BYTES);
      expect(bytes.length).toBeGreaterThan(MAX_UPLOAD_BYTES - 1024 * 1024);

      const started = expectData<StartResult>(
        await start(owner.authUserId, { size: bytes.length }),
      );
      put(started.upload_path, bytes);
      const parsed = expectData<ParseResult>(await parse(owner.authUserId, started.batch_id));
      expect(parsed).toMatchObject({ status: 'validated', row_count: 2000, error_count: 0 });

      const shown = expectData<PreviewResult>(await preview(owner.authUserId, started.batch_id));
      expect(shown.rows).toHaveLength(2000);
      expect(await count('expenses')).toBe(0);

      const report = expectData<ReportResult>(
        await confirm(owner.authUserId, started.batch_id, { expected_row_count: 2000 }),
      );
      expect(report.rows_imported).toBe(2000);
      expect(report.total_amount).toBe(shown.total_amount);
      expect(await count('expenses', `import_batch_id = $1`, [started.batch_id])).toBe(2000);
    },
  );

  it('refuses a declared size over the limit before registering anything', async () => {
    const refused = await start(owner.authUserId, { size: MAX_UPLOAD_BYTES + 1 });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.status).toBeLessThan(500);
    expect(await count('excel_import_batches')).toBe(0);
    expect(api.storage.uploads).toEqual([]);

    expect((await start(owner.authUserId, { size: MAX_UPLOAD_BYTES })).status).toBe(201);
  });

  it(
    'refuses bytes over the limit at the parse, whatever size was declared',
    { timeout: 120_000 },
    async () => {
      // A client that declared a small file and put a large one in the bucket,
      // or a bucket whose own limit was never applied: the server reads the
      // bytes it was given, so the limit is held where they are read.
      const bytes = await workbookOfSize(10, MAX_UPLOAD_BYTES + 512 * 1024);
      expect(bytes.length).toBeGreaterThan(MAX_UPLOAD_BYTES);

      const { batchId, parsed } = await uploadAndParse(bytes, { size: 4096 });
      const result = expectData<ParseResult>(parsed);
      expect(result.status).toBe('failed');
      expect(result.errors).toEqual([
        expect.objectContaining({ row: 0, column: 'file', code: 'FILE_TOO_LARGE' }),
      ]);
      expect(await batchStatus(batchId)).toBe('failed');
      expect(await count('expenses')).toBe(0);
    },
  );
});
