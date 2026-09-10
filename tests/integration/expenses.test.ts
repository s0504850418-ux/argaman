import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import type { Pool } from 'pg';

import { createTestApi, errorCode, expectData } from '../helpers/api.ts';
import type { TestApi } from '../helpers/api.ts';
import { createPool } from '../helpers/database.ts';
import {
  createCustomer,
  createCustomerUser,
  createEmployee,
  createSite,
  truncateAll,
} from '../helpers/factories.ts';
import { buildXlsx, isoDateToExcelSerial } from '../helpers/xlsx-writer.ts';

/**
 * Expenses and the mandatory import flow.
 *
 * Doc 2 section 12 opens with the rule the whole flow exists to enforce: a
 * workbook never lands straight in the tables. So the cases below are mostly
 * about the stages refusing to be skipped, and about the import being all or
 * nothing — a half-imported spreadsheet of costs is a set of numbers nobody
 * can reconcile.
 */

interface Batch {
  batch_id?: string;
  id?: string;
  status: string;
  upload_path?: string;
  upload_url?: string | null;
  row_count?: number | null;
  error_count?: number;
  errors?: { row: number; column: string; code: string }[];
  rows?: { row: number; amount: string; category_name: string }[];
  total_amount?: string;
  rows_imported?: number;
  rows_rejected?: number;
}

let pool: Pool;
let api: TestApi;

let ownerAdmin: { employeeId: string; authUserId: string };
let officeStaff: { employeeId: string; authUserId: string };
let technician: { employeeId: string; authUserId: string };
let accountOwner: { customerUserId: string; authUserId: string };

let fuelId: string;
let rentId: string;

const HEADER = ['category', 'date', 'amount', 'description'];

async function createCategory(name: string): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.expense_categories (name) values ($1) returning id`,
    [name],
  );
  return rows[0]!.id;
}

/** Puts bytes where the signed upload would have put them. */
function upload(uploadPath: string, bytes: Uint8Array): void {
  api.storage.objects.set(`expense-imports/${uploadPath}`, bytes);
}

function csv(lines: readonly (readonly string[])[]): Uint8Array {
  return new TextEncoder().encode(lines.map((line) => line.join(',')).join('\n'));
}

async function startImport(
  as: string,
  fileName = 'expenses.csv',
  mime = 'text/csv',
): Promise<Batch> {
  return expectData<Batch>(
    await api.post(
      '/expenses/import',
      { file_name: fileName, declared_mime_type: mime, file_size_bytes: 512 },
      { as },
    ),
  );
}

/** Upload, parse, preview — everything up to the confirmation. */
async function uploadAndPreview(bytes: Uint8Array, fileName = 'expenses.csv'): Promise<Batch> {
  const started = await startImport(ownerAdmin.authUserId, fileName);
  upload(started.upload_path!, bytes);

  await api.post(`/expenses/import/${started.batch_id!}/parse`, {}, { as: ownerAdmin.authUserId });
  const preview = expectData<Batch>(
    await api.post(
      `/expenses/import/${started.batch_id!}/preview`,
      {},
      { as: ownerAdmin.authUserId },
    ),
  );
  return { ...preview, batch_id: started.batch_id! };
}

async function expenseRows(): Promise<
  { amount: string; source: string; import_batch_id: string | null; date: string }[]
> {
  const { rows } = await pool.query<{
    amount: string;
    source: string;
    import_batch_id: string | null;
    date: string;
  }>(
    `select amount::text as amount, source::text as source, import_batch_id, date
       from public.expenses where deleted_at is null order by date, amount`,
  );
  return rows;
}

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

  ownerAdmin = await createEmployee(pool, 'owner_admin');
  officeStaff = await createEmployee(pool, 'office_staff');
  technician = await createEmployee(pool, 'technician');

  const customerId = await createCustomer(pool, 'Bakery');
  await createSite(pool, customerId, 'Bakery branch');
  accountOwner = await createCustomerUser(pool, customerId, 'primary_account_owner');

  fuelId = await createCategory('דלק');
  rentId = await createCategory('שכירות');
});

describe('categories', () => {
  it('are listed and created by management', async () => {
    const created = expectData<{ id: string; name: string; is_active: boolean }>(
      await api.post('/expense-categories', { name: 'ביטוח' }, { as: ownerAdmin.authUserId }),
    );
    expect(created.is_active).toBe(true);

    const listed = expectData<{ items: { name: string }[] }>(
      await api.get('/expense-categories', { as: ownerAdmin.authUserId }),
    );
    expect(listed.items.map((item) => item.name)).toContain('ביטוח');
  });

  it('refuse a duplicate name', async () => {
    const response = await api.post(
      '/expense-categories',
      { name: 'דלק' },
      { as: ownerAdmin.authUserId },
    );
    expect(errorCode(response)).toBe('CONFLICT');
  });

  it('are retired rather than deleted, keeping old expenses readable', async () => {
    await api.post(
      '/expenses',
      { category_id: fuelId, date: '2026-03-01', amount: '100.00' },
      { as: ownerAdmin.authUserId },
    );

    await api.patch(
      `/expense-categories/${fuelId}`,
      { is_active: false },
      { as: ownerAdmin.authUserId },
    );

    // The past expense still resolves its category name.
    const listed = expectData<{ items: { category_name: string }[] }>(
      await api.get('/expenses', { as: ownerAdmin.authUserId }),
    );
    expect(listed.items[0]?.category_name).toBe('דלק');

    // And the retired category takes no new ones.
    const refused = await api.post(
      '/expenses',
      { category_id: fuelId, date: '2026-03-02', amount: '50.00' },
      { as: ownerAdmin.authUserId },
    );
    expect(errorCode(refused)).toBe('VALIDATION_FAILED');
  });

  it('refuses a rename onto a name already in use', async () => {
    const response = await api.patch(
      `/expense-categories/${fuelId}`,
      { name: 'שכירות' },
      { as: ownerAdmin.authUserId },
    );

    // The unique index would refuse it anyway; saying which name is taken is
    // the difference between a rename somebody can fix and one that looks
    // broken.
    expect(errorCode(response)).toBe('CONFLICT');
  });

  it('allows a rename that only changes the case of its own name', async () => {
    const response = await api.patch(
      `/expense-categories/${rentId}`,
      { name: 'שכירות ' },
      { as: ownerAdmin.authUserId },
    );

    // A category is not in conflict with itself.
    expect(response.status).toBe(200);
  });

  it('belong to management alone', async () => {
    for (const actor of [officeStaff, technician, accountOwner]) {
      const response = await api.post(
        '/expense-categories',
        { name: 'ניסיון' },
        { as: actor.authUserId },
      );
      expect(response.status).toBe(403);
    }
  });
});

describe('recording an expense by hand', () => {
  it('records it as a manual entry', async () => {
    const created = expectData<{ id: string; source: string; amount: string }>(
      await api.post(
        '/expenses',
        { category_id: rentId, date: '2026-03-01', amount: '5000.00', description: 'שכירות מרץ' },
        { as: ownerAdmin.authUserId },
      ),
    );

    expect(created.source).toBe('manual');
    expect(created.amount).toBe('5000.00');
  });

  it('refuses a category that does not exist', async () => {
    const response = await api.post(
      '/expenses',
      { category_id: '00000000-0000-4000-8000-000000000000', date: '2026-03-01', amount: '10.00' },
      { as: ownerAdmin.authUserId },
    );
    expect(response.status).toBe(404);
  });

  it('belongs to management alone, office staff included', async () => {
    for (const actor of [officeStaff, technician, accountOwner]) {
      const response = await api.post(
        '/expenses',
        { category_id: fuelId, date: '2026-03-01', amount: '10.00' },
        { as: actor.authUserId },
      );
      expect(response.status).toBe(403);
    }
  });

  it('totals by category over a window', async () => {
    await api.post(
      '/expenses',
      { category_id: fuelId, date: '2026-03-01', amount: '120.50' },
      { as: ownerAdmin.authUserId },
    );
    await api.post(
      '/expenses',
      { category_id: fuelId, date: '2026-03-15', amount: '79.50' },
      { as: ownerAdmin.authUserId },
    );
    await api.post(
      '/expenses',
      { category_id: rentId, date: '2026-04-01', amount: '5000.00' },
      { as: ownerAdmin.authUserId },
    );

    const totals = expectData<{
      total: string;
      by_category: { category_name: string; total: string; expense_count: number }[];
    }>(
      await api.get('/expenses/totals?from=2026-03-01&to=2026-03-31', {
        as: ownerAdmin.authUserId,
      }),
    );

    expect(totals.total).toBe('200.00');
    expect(totals.by_category).toHaveLength(1);
    expect(totals.by_category[0]).toMatchObject({ category_name: 'דלק', expense_count: 2 });
  });
});

describe('the import flow, stage by stage', () => {
  it('starts with a batch and a place to put the file, and names the key itself', async () => {
    const started = await startImport(ownerAdmin.authUserId);

    expect(started.status).toBe('uploaded');
    // The key is derived from the id the database chose, so a caller can never
    // choose the path it writes to.
    expect(started.upload_path).toBe(`batches/${started.batch_id!}.csv`);
    expect(api.storage.uploads[0]?.bucket).toBe('expense-imports');
  });

  it('will not parse a file that was never uploaded', async () => {
    const started = await startImport(ownerAdmin.authUserId);

    const response = await api.post(
      `/expenses/import/${started.batch_id!}/parse`,
      {},
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
  });

  it('validates a good file and counts its rows', async () => {
    const started = await startImport(ownerAdmin.authUserId);
    upload(
      started.upload_path!,
      csv([HEADER, ['דלק', '2026-03-01', '120.50', 'תדלוק'], ['שכירות', '2026-03-01', '5000', '']]),
    );

    const parsed = expectData<Batch>(
      await api.post(
        `/expenses/import/${started.batch_id!}/parse`,
        {},
        { as: ownerAdmin.authUserId },
      ),
    );

    expect(parsed.status).toBe('validated');
    expect(parsed.row_count).toBe(2);
    expect(parsed.errors).toEqual([]);
  });

  it('fails a file with a bad row and keeps the whole error list', async () => {
    const started = await startImport(ownerAdmin.authUserId);
    upload(
      started.upload_path!,
      csv([HEADER, ['לא קיימת', '2026-03-01', '10', ''], ['דלק', 'מתישהו', '10', '']]),
    );

    const parsed = expectData<Batch>(
      await api.post(
        `/expenses/import/${started.batch_id!}/parse`,
        {},
        { as: ownerAdmin.authUserId },
      ),
    );

    expect(parsed.status).toBe('failed');
    expect(parsed.errors?.map((error) => error.code).sort()).toEqual([
      'INVALID_DATE',
      'UNKNOWN_CATEGORY',
    ]);

    // Nothing was written.
    expect(await expenseRows()).toEqual([]);
  });

  it('will not preview a file that has not been validated', async () => {
    const started = await startImport(ownerAdmin.authUserId);

    const response = await api.post(
      `/expenses/import/${started.batch_id!}/preview`,
      {},
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('INVALID_STATUS_TRANSITION');
  });

  it('previews what would be written, and what it would cost', async () => {
    const preview = await uploadAndPreview(
      csv([HEADER, ['דלק', '2026-03-01', '120.50', 'תדלוק'], ['שכירות', '2026-03-01', '5000', '']]),
    );

    expect(preview.status).toBe('previewed');
    expect(preview.rows).toHaveLength(2);
    expect(preview.total_amount).toBe('5120.50');
    // Still nothing written: a preview is a preview.
    expect(await expenseRows()).toEqual([]);
  });

  it('will not confirm a file nobody previewed', async () => {
    const started = await startImport(ownerAdmin.authUserId);
    upload(started.upload_path!, csv([HEADER, ['דלק', '2026-03-01', '10', '']]));
    await api.post(
      `/expenses/import/${started.batch_id!}/parse`,
      {},
      { as: ownerAdmin.authUserId },
    );

    const response = await api.post(
      `/expenses/import/${started.batch_id!}/confirm`,
      { expected_row_count: 1 },
      { as: ownerAdmin.authUserId },
    );

    // Doc 2 section 12 puts User Confirmation after Preview.
    expect(errorCode(response)).toBe('INVALID_STATUS_TRANSITION');
  });

  it('imports on confirmation and reports what it did', async () => {
    const preview = await uploadAndPreview(
      csv([HEADER, ['דלק', '2026-03-01', '120.50', 'תדלוק'], ['שכירות', '2026-03-05', '5000', '']]),
    );

    const report = expectData<Batch>(
      await api.post(
        `/expenses/import/${preview.batch_id!}/confirm`,
        { expected_row_count: 2 },
        { as: ownerAdmin.authUserId },
      ),
    );

    expect(report.status).toBe('imported');
    expect(report.rows_imported).toBe(2);
    expect(report.rows_rejected).toBe(0);
    expect(report.total_amount).toBe('5120.50');

    const written = await expenseRows();
    expect(written).toHaveLength(2);
    // Every imported row names the batch it came from, so a bad import can be
    // traced and withdrawn as a unit.
    expect(written.every((row) => row.source === 'excel_import')).toBe(true);
    expect(written.every((row) => row.import_batch_id === preview.batch_id)).toBe(true);
  });

  it('refuses a confirmation that does not match the preview', async () => {
    const preview = await uploadAndPreview(csv([HEADER, ['דלק', '2026-03-01', '10', '']]));

    const response = await api.post(
      `/expenses/import/${preview.batch_id!}/confirm`,
      { expected_row_count: 5 },
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('CONFLICT');
    expect(await expenseRows()).toEqual([]);
  });

  it('imports once: a confirmed batch is finished', async () => {
    const preview = await uploadAndPreview(csv([HEADER, ['דלק', '2026-03-01', '10', '']]));
    await api.post(
      `/expenses/import/${preview.batch_id!}/confirm`,
      { expected_row_count: 1 },
      { as: ownerAdmin.authUserId },
    );

    const again = await api.post(
      `/expenses/import/${preview.batch_id!}/confirm`,
      { expected_row_count: 1 },
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(again)).toBe('INVALID_STATUS_TRANSITION');
    expect(await expenseRows()).toHaveLength(1);
  });

  it('imports nothing when a category was retired between preview and confirm', async () => {
    const preview = await uploadAndPreview(
      csv([HEADER, ['דלק', '2026-03-01', '10', ''], ['שכירות', '2026-03-01', '20', '']]),
    );

    // The file is re-validated inside the transaction, so a change here is
    // caught rather than producing a dangling row.
    await api.patch(
      `/expense-categories/${fuelId}`,
      { is_active: false },
      { as: ownerAdmin.authUserId },
    );

    const response = await api.post(
      `/expenses/import/${preview.batch_id!}/confirm`,
      { expected_row_count: 2 },
      { as: ownerAdmin.authUserId },
    );

    expect(errorCode(response)).toBe('VALIDATION_FAILED');
    // All or nothing: the row whose category still existed was not imported
    // either.
    expect(await expenseRows()).toEqual([]);
  });

  it('runs the whole flow on a real xlsx, dates and all', async () => {
    const workbook = await buildXlsx([
      ['קטגוריה', 'תאריך', 'סכום', 'תיאור'],
      ['דלק', isoDateToExcelSerial('2026-03-01'), 120.5, 'תדלוק'],
      ['שכירות', isoDateToExcelSerial('2026-03-05'), 5000, null],
    ]);

    const preview = await uploadAndPreview(workbook, 'expenses.xlsx');

    expect(preview.rows).toHaveLength(2);
    expect(preview.total_amount).toBe('5120.50');

    const report = expectData<Batch>(
      await api.post(
        `/expenses/import/${preview.batch_id!}/confirm`,
        { expected_row_count: 2 },
        { as: ownerAdmin.authUserId },
      ),
    );

    expect(report.rows_imported).toBe(2);
    const written = await expenseRows();
    // The serial became the date the office meant.
    expect(written.map((row) => row.date)).toEqual(['2026-03-01', '2026-03-05']);
  });

  it('belongs to management alone at every stage', async () => {
    const preview = await uploadAndPreview(csv([HEADER, ['דלק', '2026-03-01', '10', '']]));

    for (const actor of [officeStaff, technician, accountOwner]) {
      const start = await api.post(
        '/expenses/import',
        { file_name: 'x.csv', declared_mime_type: 'text/csv', file_size_bytes: 10 },
        { as: actor.authUserId },
      );
      expect(start.status).toBe(403);

      const confirm = await api.post(
        `/expenses/import/${preview.batch_id!}/confirm`,
        { expected_row_count: 1 },
        { as: actor.authUserId },
      );
      expect(confirm.status).toBe(403);
    }
  });

  it('lists batches with their outcome, so a past import can be found', async () => {
    const preview = await uploadAndPreview(csv([HEADER, ['דלק', '2026-03-01', '10', '']]));
    await api.post(
      `/expenses/import/${preview.batch_id!}/confirm`,
      { expected_row_count: 1 },
      { as: ownerAdmin.authUserId },
    );

    const listed = expectData<{ items: { id: string; status: string; row_count: number }[] }>(
      await api.get('/expenses/imports', { as: ownerAdmin.authUserId }),
    );

    expect(listed.items).toHaveLength(1);
    expect(listed.items[0]).toMatchObject({ status: 'imported', row_count: 1 });
  });
});
