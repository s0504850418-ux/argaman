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
  createSitePlan,
  createVisit,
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
 *
 * Since 2026-09-27 (owner instruction, part D; DECISIONS.md §41): open entry,
 * closed financial view. The office records and reads expenses, never a
 * payroll row and never a total — proved below through every read the API
 * has, and through the database itself — and every expense carries its cost
 * classification and, for a direct cost, an optional attribution.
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
let customerId: string;
let siteId: string;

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

  customerId = await createCustomer(pool, 'Bakery');
  siteId = await createSite(pool, customerId, 'Bakery branch');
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

  it('is open to the office and to management, and to nobody else (2026-09-27, part D.4)', async () => {
    for (const actor of [technician, accountOwner]) {
      const response = await api.post(
        '/expenses',
        { category_id: fuelId, date: '2026-03-01', amount: '10.00' },
        { as: actor.authUserId },
      );
      expect(response.status).toBe(403);
    }

    const byOffice = await api.post(
      '/expenses',
      { category_id: fuelId, date: '2026-03-01', amount: '10.00' },
      { as: officeStaff.authUserId },
    );
    expect(byOffice.status).toBe(201);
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

  it('gives every imported row its category’s default classification', async () => {
    await pool.query(
      `update public.expense_categories
          set default_cost_class = 'fixed', default_fixed_kind = 'field_crew'
        where id = $1`,
      [fuelId],
    );
    const preview = await uploadAndPreview(
      csv([HEADER, ['דלק', '2026-03-01', '10', ''], ['שכירות', '2026-03-01', '20', '']]),
    );
    await api.post(
      `/expenses/import/${preview.batch_id!}/confirm`,
      { expected_row_count: 2 },
      { as: ownerAdmin.authUserId },
    );

    const { rows } = await pool.query<{ amount: string; cost_class: string; fixed_kind: string }>(
      `select amount::text as amount, cost_class::text as cost_class, fixed_kind::text as fixed_kind
         from public.expenses order by amount`,
    );
    expect(rows).toEqual([
      { amount: '10.00', cost_class: 'fixed', fixed_kind: 'field_crew' },
      // שכירות was created with nothing but a name: "other", fixed / overhead.
      { amount: '20.00', cost_class: 'fixed', fixed_kind: 'overhead' },
    ]);
  });
});

// ---------------------------------------------------------------------------
// Open entry, closed financial view (owner instruction 2026-09-27, part D)
// ---------------------------------------------------------------------------

interface ExpenseRow {
  id: string;
  category_id: string;
  category_name: string;
  amount: string;
  description: string | null;
  recorded_by_employee_id: string;
  recorded_by_name: string;
  created_at: string;
  cost_class: string;
  fixed_kind: string | null;
  customer_id: string | null;
  customer_name: string | null;
  site_id: string | null;
  site_name: string | null;
  visit_id: string | null;
  visit_date: string | null;
}

async function createPayrollCategory(name = 'שכר'): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.expense_categories (name, default_cost_class, default_fixed_kind, is_payroll)
     values ($1, 'fixed', 'field_crew', true) returning id`,
    [name],
  );
  return rows[0]!.id;
}

async function createPartsCategory(): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `insert into public.expense_categories (name, default_cost_class, default_fixed_kind)
     values ('חלקים וחומרים', 'direct', null) returning id`,
  );
  return rows[0]!.id;
}

async function listAs(as: string, query = ''): Promise<ExpenseRow[]> {
  return expectData<{ items: ExpenseRow[] }>(await api.get(`/expenses${query}`, { as })).items;
}

describe('the office records expenses', () => {
  it('searches on the server, over all the rows (round 2d item 1.3)', async () => {
    await api.post(
      '/expenses',
      { category_id: fuelId, date: '2026-09-10', amount: '310.40', description: 'תדלוק ואן' },
      { as: officeStaff.authUserId },
    );
    await api.post(
      '/expenses',
      { category_id: fuelId, date: '2026-09-11', amount: '24.00', description: 'חניה' },
      { as: officeStaff.authUserId },
    );

    const byDescription = expectData<{ items: ExpenseRow[] }>(
      await api.get(`/expenses?q=${encodeURIComponent('תדלוק')}`, {
        as: officeStaff.authUserId,
      }),
    ).items;
    expect(byDescription.map((row) => row.description)).toEqual(['תדלוק ואן']);

    const nothing = expectData<{ items: ExpenseRow[] }>(
      await api.get(`/expenses?q=${encodeURIComponent('גנרטור')}`, {
        as: officeStaff.authUserId,
      }),
    ).items;
    expect(nothing).toEqual([]);
  });

  it('records one, and the row names who recorded it and when', async () => {
    const before = Date.now();
    const created = expectData<ExpenseRow>(
      await api.post(
        '/expenses',
        { category_id: fuelId, date: '2026-09-10', amount: '310.40', description: 'תדלוק ואן' },
        { as: officeStaff.authUserId },
      ),
    );

    expect(created.recorded_by_employee_id).toBe(officeStaff.employeeId);
    expect(created.recorded_by_name).toBe('office_staff fixture');
    expect(new Date(created.created_at).getTime()).toBeGreaterThanOrEqual(before - 1000);

    // On the row in the list, for both roles — not only in the audit log.
    for (const as of [officeStaff.authUserId, ownerAdmin.authUserId]) {
      const [row] = await listAs(as);
      expect(row).toMatchObject({
        id: created.id,
        recorded_by_name: 'office_staff fixture',
        created_at: created.created_at,
      });
    }
  });

  it('gets no summary of any kind', async () => {
    await api.post(
      '/expenses',
      { category_id: fuelId, date: '2026-09-10', amount: '10.00' },
      { as: officeStaff.authUserId },
    );

    for (const path of [
      '/expenses/totals',
      '/financial-dashboard',
      '/technician-hour-cost',
      '/business-summary',
    ]) {
      const response = await api.get(path, { as: officeStaff.authUserId });
      expect(response.status, path).toBe(403);
    }
  });

  it('never manages the category list, which stays the owner’s', async () => {
    const created = await api.post(
      '/expense-categories',
      { name: 'חדשה' },
      { as: officeStaff.authUserId },
    );
    expect(created.status).toBe(403);

    const renamed = await api.patch(
      `/expense-categories/${fuelId}`,
      { name: 'שם אחר' },
      { as: officeStaff.authUserId },
    );
    expect(renamed.status).toBe(403);
  });

  it('never imports, nor reads the import history, which stays the owner’s', async () => {
    const started = await startImport(ownerAdmin.authUserId);

    const listed = await api.get('/expenses/imports', { as: officeStaff.authUserId });
    expect(listed.status).toBe(403);
    const one = await api.get(`/expenses/import/${started.batch_id!}`, {
      as: officeStaff.authUserId,
    });
    expect(one.status).toBe(403);
    const start = await api.post(
      '/expenses/import',
      { file_name: 'x.csv', declared_mime_type: 'text/csv', file_size_bytes: 10 },
      { as: officeStaff.authUserId },
    );
    expect(start.status).toBe(403);

    // Management still reads both.
    expect((await api.get('/expenses/imports', { as: ownerAdmin.authUserId })).status).toBe(200);
    expect(
      (await api.get(`/expenses/import/${started.batch_id!}`, { as: ownerAdmin.authUserId }))
        .status,
    ).toBe(200);
  });

  it('is refused to a senior technician, a technician and every customer role', async () => {
    const siteEmployee = await createCustomerUser(pool, customerId, 'site_employee', {
      siteIds: [siteId],
    });
    const senior = await createEmployee(pool, 'senior_technician');
    for (const actor of [senior, technician, accountOwner, siteEmployee]) {
      expect((await api.get('/expenses', { as: actor.authUserId })).status).toBe(403);
      expect((await api.get('/expense-categories', { as: actor.authUserId })).status).toBe(403);
    }
  });
});

describe('payroll is closed to the office, by every way of asking', () => {
  let payrollId: string;
  let salary: ExpenseRow;
  let fuel: ExpenseRow;

  beforeEach(async () => {
    payrollId = await createPayrollCategory();
    salary = expectData<ExpenseRow>(
      await api.post(
        '/expenses',
        {
          category_id: payrollId,
          date: '2026-09-10',
          amount: '12500.00',
          description: 'משכורת ספטמבר — ישראל ישראלי',
        },
        { as: ownerAdmin.authUserId, idempotencyKey: '5a1a0000-0000-4000-8000-000000000001' },
      ),
    );
    fuel = expectData<ExpenseRow>(
      await api.post(
        '/expenses',
        { category_id: fuelId, date: '2026-09-10', amount: '200.00' },
        { as: officeStaff.authUserId },
      ),
    );
  });

  it('lets management record and read it', async () => {
    expect(salary.cost_class).toBe('fixed');
    expect(salary.fixed_kind).toBe('field_crew');
    expect((await listAs(ownerAdmin.authUserId)).map((row) => row.id)).toContain(salary.id);
    expect(
      expectData<ExpenseRow>(await api.get(`/expenses/${salary.id}`, { as: ownerAdmin.authUserId }))
        .amount,
    ).toBe('12500.00');
  });

  it('leaves it out of the office’s list', async () => {
    const ids = (await listAs(officeStaff.authUserId)).map((row) => row.id);
    expect(ids).toEqual([fuel.id]);
  });

  it('answers a direct read by id as not found — the same as an id that does not exist', async () => {
    const response = await api.get(`/expenses/${salary.id}`, { as: officeStaff.authUserId });
    expect(response.status).toBe(404);
    expect(errorCode(response)).toBe('NOT_FOUND');
    expect(JSON.stringify(response.body)).not.toContain('12500');

    const missing = await api.get('/expenses/00000000-0000-4000-8000-000000000000', {
      as: officeStaff.authUserId,
    });
    expect(missing.body).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
    expect((response.body as { error: { message: string } }).error.message).toBe(
      (missing.body as { error: { message: string } }).error.message,
    );

    // Its own rows the office reads by id as usual.
    expect((await api.get(`/expenses/${fuel.id}`, { as: officeStaff.authUserId })).status).toBe(
      200,
    );
  });

  it('returns nothing for a filter on the payroll category, or on its classification', async () => {
    for (const query of [
      `?category_id=${payrollId}`,
      '?cost_class=fixed&fixed_kind=field_crew',
      '?from=2026-09-10&to=2026-09-10',
      '?source=manual',
    ]) {
      const ids = (await listAs(officeStaff.authUserId, query)).map((row) => row.id);
      expect(ids, query).not.toContain(salary.id);
    }
    expect(await listAs(officeStaff.authUserId, `?category_id=${payrollId}`)).toEqual([]);
  });

  it('never hands the office the payroll category, not even its name', async () => {
    const officeCategories = expectData<{ items: { id: string; name: string }[] }>(
      await api.get('/expense-categories', { as: officeStaff.authUserId }),
    ).items;
    expect(officeCategories.map((category) => category.id)).not.toContain(payrollId);

    const ownerCategories = expectData<{ items: { id: string; is_payroll: boolean }[] }>(
      await api.get('/expense-categories', { as: ownerAdmin.authUserId }),
    ).items;
    expect(ownerCategories.find((category) => category.id === payrollId)?.is_payroll).toBe(true);
  });

  it('refuses the office a payroll expense as a category that does not exist, and writes nothing', async () => {
    const response = await api.post(
      '/expenses',
      { category_id: payrollId, date: '2026-09-11', amount: '1.00' },
      { as: officeStaff.authUserId },
    );
    expect(response.status).toBe(404);

    const { rows } = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.expenses where category_id = $1`,
      [payrollId],
    );
    expect(rows[0]!.n).toBe(1);
  });

  it('does not replay management’s stored response to the office under the same key', async () => {
    // Idempotency is keyed on the actor, so the owner's key in the office's
    // hands is a new request — and a refused one.
    const response = await api.post(
      '/expenses',
      {
        category_id: payrollId,
        date: '2026-09-10',
        amount: '12500.00',
        description: 'משכורת ספטמבר — ישראל ישראלי',
      },
      { as: officeStaff.authUserId, idempotencyKey: '5a1a0000-0000-4000-8000-000000000001' },
    );
    expect(response.status).toBe(404);
    expect(JSON.stringify(response.body)).not.toContain(salary.id);
  });

  it('appears in no other read the office can make', async () => {
    const search = await api.get(`/search?q=${encodeURIComponent('ישראל ישראלי')}`, {
      as: officeStaff.authUserId,
    });
    expect(search.status).toBe(200);
    expect(JSON.stringify(search.body)).not.toContain('12500');
    expect(JSON.stringify(search.body)).not.toContain(salary.id);

    // The audit trail, where the recording is written, is management's alone.
    expect((await api.get('/audit-log', { as: officeStaff.authUserId })).status).toBe(403);
  });

  it('gives the office nothing for a text search that names the salary row (round 2d item 1.3)', async () => {
    const query = `?q=${encodeURIComponent('ישראל ישראלי')}`;

    // The payroll guard applies before the search, so the office's own words
    // for the salary row find nothing — while management's same search does.
    const officeRows = await listAs(officeStaff.authUserId, query);
    expect(officeRows).toEqual([]);

    const ownerRows = await listAs(ownerAdmin.authUserId, query);
    expect(ownerRows.map((row) => row.id)).toEqual([salary.id]);
  });

  it('is refused by the database when the office is named as its recorder, whoever connects', async () => {
    // Straight through the privileged connection the server itself uses,
    // which RLS does not see: the trigger is what holds.
    await expect(
      pool.query(
        `insert into public.expenses (category_id, date, amount, recorded_by_employee_id, cost_class, fixed_kind)
         values ($1, '2026-09-12', 1, $2, 'fixed', 'field_crew')`,
        [payrollId, officeStaff.employeeId],
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // Nor may an office row be moved into payroll afterwards.
    await expect(
      pool.query(
        `update public.expenses set category_id = $1, cost_class = 'fixed', fixed_kind = 'field_crew' where id = $2`,
        [payrollId, fuel.id],
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // Management, through the same connection, may.
    await pool.query(
      `insert into public.expenses (category_id, date, amount, recorded_by_employee_id, cost_class, fixed_kind)
       values ($1, '2026-09-12', 1, $2, 'fixed', 'field_crew')`,
      [payrollId, ownerAdmin.employeeId],
    );
  });

  it('keeps a payroll category payroll: the flag is never cleared', async () => {
    const response = await api.patch(
      `/expense-categories/${payrollId}`,
      { is_payroll: false },
      { as: ownerAdmin.authUserId },
    );
    expect(errorCode(response)).toBe('VALIDATION_FAILED');

    await expect(
      pool.query(`update public.expense_categories set is_payroll = false where id = $1`, [
        payrollId,
      ]),
    ).rejects.toMatchObject({ code: '23001' });

    // Marking another category payroll is allowed, and closes it at once.
    const marked = await api.patch(
      `/expense-categories/${fuelId}`,
      { is_payroll: true },
      { as: ownerAdmin.authUserId },
    );
    expect(marked.status).toBe(200);
    expect(await listAs(officeStaff.authUserId)).toEqual([]);
  });
});

describe('cost classification', () => {
  it('takes the category’s default when the entry names none', async () => {
    const partsId = await createPartsCategory();
    const parts = expectData<ExpenseRow>(
      await api.post(
        '/expenses',
        { category_id: partsId, date: '2026-09-10', amount: '80.00' },
        { as: officeStaff.authUserId },
      ),
    );
    expect(parts).toMatchObject({ cost_class: 'direct', fixed_kind: null });

    const rent = expectData<ExpenseRow>(
      await api.post(
        '/expenses',
        { category_id: rentId, date: '2026-09-10', amount: '5000.00' },
        { as: officeStaff.authUserId },
      ),
    );
    expect(rent).toMatchObject({ cost_class: 'fixed', fixed_kind: 'overhead' });
  });

  it('lets the entry change the preselection', async () => {
    const created = expectData<ExpenseRow>(
      await api.post(
        '/expenses',
        {
          category_id: rentId,
          date: '2026-09-10',
          amount: '900.00',
          cost_class: 'fixed',
          fixed_kind: 'field_crew',
        },
        { as: officeStaff.authUserId },
      ),
    );
    expect(created).toMatchObject({ cost_class: 'fixed', fixed_kind: 'field_crew' });
  });

  it('refuses a fixed cost without its second mark, and a direct cost with one', async () => {
    for (const body of [
      { cost_class: 'fixed' },
      { cost_class: 'fixed', fixed_kind: null },
      { cost_class: 'direct', fixed_kind: 'overhead' },
      { fixed_kind: 'overhead' },
      { cost_class: 'variable' },
    ]) {
      const response = await api.post(
        '/expenses',
        { category_id: fuelId, date: '2026-09-10', amount: '1.00', ...body },
        { as: officeStaff.authUserId },
      );
      expect(errorCode(response), JSON.stringify(body)).toBe('VALIDATION_FAILED');
    }
  });

  it('is required by the database, whoever writes', async () => {
    await expect(
      pool.query(
        `insert into public.expenses (category_id, date, amount, recorded_by_employee_id)
         values ($1, '2026-09-10', 1, $2)`,
        [fuelId, ownerAdmin.employeeId],
      ),
    ).rejects.toMatchObject({ code: '23502' });
    await expect(
      pool.query(
        `insert into public.expenses (category_id, date, amount, recorded_by_employee_id, cost_class)
         values ($1, '2026-09-10', 1, $2, 'fixed')`,
        [fuelId, ownerAdmin.employeeId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      pool.query(
        `insert into public.expenses (category_id, date, amount, recorded_by_employee_id, cost_class, fixed_kind)
         values ($1, '2026-09-10', 1, $2, 'direct', 'overhead')`,
        [fuelId, ownerAdmin.employeeId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('gives a category a default the owner chooses, "other" when none is named', async () => {
    const direct = expectData<{ default_cost_class: string; default_fixed_kind: string | null }>(
      await api.post(
        '/expense-categories',
        { name: 'קבלני משנה', default_cost_class: 'direct' },
        { as: ownerAdmin.authUserId },
      ),
    );
    expect(direct).toMatchObject({ default_cost_class: 'direct', default_fixed_kind: null });

    const other = expectData<{ default_cost_class: string; default_fixed_kind: string | null }>(
      await api.post('/expense-categories', { name: 'שונות' }, { as: ownerAdmin.authUserId }),
    );
    expect(other).toMatchObject({ default_cost_class: 'fixed', default_fixed_kind: 'overhead' });

    const changed = expectData<{ default_cost_class: string; default_fixed_kind: string | null }>(
      await api.patch(
        `/expense-categories/${fuelId}`,
        { default_cost_class: 'fixed', default_fixed_kind: 'field_crew' },
        { as: ownerAdmin.authUserId },
      ),
    );
    expect(changed).toMatchObject({
      default_cost_class: 'fixed',
      default_fixed_kind: 'field_crew',
    });

    const incomplete = await api.post(
      '/expense-categories',
      { name: 'חסרה', default_cost_class: 'fixed' },
      { as: ownerAdmin.authUserId },
    );
    expect(errorCode(incomplete)).toBe('VALIDATION_FAILED');
  });
});

describe('attributing a direct cost', () => {
  let partsId: string;
  let planId: string;
  let visitId: string;
  let otherCustomerId: string;
  let otherSiteId: string;

  beforeEach(async () => {
    partsId = await createPartsCategory();
    planId = await createSitePlan(pool, siteId, ownerAdmin.employeeId);
    visitId = await createVisit(pool, siteId, planId, { scheduledDate: '2026-09-08' });
    otherCustomerId = await createCustomer(pool, 'Deli');
    otherSiteId = await createSite(pool, otherCustomerId, 'Deli branch');
  });

  it('fills the site and the customer from the visit', async () => {
    const created = expectData<ExpenseRow>(
      await api.post(
        '/expenses',
        { category_id: partsId, date: '2026-09-08', amount: '450.00', visit_id: visitId },
        { as: officeStaff.authUserId },
      ),
    );
    expect(created).toMatchObject({
      visit_id: visitId,
      visit_date: '2026-09-08',
      site_id: siteId,
      site_name: 'Bakery branch',
      customer_id: customerId,
      customer_name: 'Bakery',
    });

    const bySite = await listAs(ownerAdmin.authUserId, `?site_id=${siteId}`);
    expect(bySite.map((row) => row.id)).toEqual([created.id]);
    const byCustomer = await listAs(ownerAdmin.authUserId, `?customer_id=${otherCustomerId}`);
    expect(byCustomer).toEqual([]);
  });

  it('takes a customer alone, or a site alone', async () => {
    const toCustomer = expectData<ExpenseRow>(
      await api.post(
        '/expenses',
        { category_id: partsId, date: '2026-09-08', amount: '1.00', customer_id: otherCustomerId },
        { as: officeStaff.authUserId },
      ),
    );
    expect(toCustomer).toMatchObject({ customer_id: otherCustomerId, site_id: null });

    const toSite = expectData<ExpenseRow>(
      await api.post(
        '/expenses',
        { category_id: partsId, date: '2026-09-08', amount: '1.00', site_id: otherSiteId },
        { as: officeStaff.authUserId },
      ),
    );
    expect(toSite).toMatchObject({ customer_id: otherCustomerId, site_id: otherSiteId });
  });

  it('refuses a parent that contradicts its child', async () => {
    const wrongSite = await api.post(
      '/expenses',
      {
        category_id: partsId,
        date: '2026-09-08',
        amount: '1.00',
        visit_id: visitId,
        site_id: otherSiteId,
      },
      { as: officeStaff.authUserId },
    );
    expect(errorCode(wrongSite)).toBe('VALIDATION_FAILED');

    const wrongCustomer = await api.post(
      '/expenses',
      {
        category_id: partsId,
        date: '2026-09-08',
        amount: '1.00',
        site_id: siteId,
        customer_id: otherCustomerId,
      },
      { as: officeStaff.authUserId },
    );
    expect(errorCode(wrongCustomer)).toBe('VALIDATION_FAILED');

    const unknownVisit = await api.post(
      '/expenses',
      {
        category_id: partsId,
        date: '2026-09-08',
        amount: '1.00',
        visit_id: '00000000-0000-4000-8000-000000000000',
      },
      { as: officeStaff.authUserId },
    );
    expect(unknownVisit.status).toBe(404);
  });

  it('belongs to a direct cost only', async () => {
    const response = await api.post(
      '/expenses',
      { category_id: fuelId, date: '2026-09-08', amount: '1.00', site_id: siteId },
      { as: officeStaff.authUserId },
    );
    expect(errorCode(response)).toBe('VALIDATION_FAILED');

    await expect(
      pool.query(
        `insert into public.expenses
           (category_id, date, amount, recorded_by_employee_id, cost_class, fixed_kind, site_id)
         values ($1, '2026-09-08', 1, $2, 'fixed', 'overhead', $3)`,
        [fuelId, ownerAdmin.employeeId, siteId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('is kept consistent by the database, whoever writes', async () => {
    // Only the visit: the trigger fills the rest.
    const { rows } = await pool.query<{ site_id: string; customer_id: string }>(
      `insert into public.expenses
         (category_id, date, amount, recorded_by_employee_id, cost_class, visit_id)
       values ($1, '2026-09-08', 1, $2, 'direct', $3)
       returning site_id, customer_id`,
      [partsId, ownerAdmin.employeeId, visitId],
    );
    expect(rows[0]).toEqual({ site_id: siteId, customer_id: customerId });

    // A contradiction is refused.
    await expect(
      pool.query(
        `insert into public.expenses
           (category_id, date, amount, recorded_by_employee_id, cost_class, visit_id, site_id)
         values ($1, '2026-09-08', 1, $2, 'direct', $3, $4)`,
        [partsId, ownerAdmin.employeeId, visitId, otherSiteId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      pool.query(
        `insert into public.expenses
           (category_id, date, amount, recorded_by_employee_id, cost_class, site_id, customer_id)
         values ($1, '2026-09-08', 1, $2, 'direct', $3, $4)`,
        [partsId, ownerAdmin.employeeId, siteId, otherCustomerId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('the same expense file imported twice (DECISIONS.md section 40)', () => {
  it('warns in the preview, refuses without an explicit confirmation, and records the one given', async () => {
    const bytes = csv([HEADER, ['דלק', '2026-03-01', '10', 'תדלוק']]);
    const first = await uploadAndPreview(bytes);
    expectData(
      await api.post(
        `/expenses/import/${first.batch_id!}/confirm`,
        { expected_row_count: 1 },
        { as: ownerAdmin.authUserId },
      ),
    );

    const second = (await uploadAndPreview(bytes, 'expenses-again.csv')) as Batch & {
      duplicate_warning?: string | null;
      duplicate_of?: { id: string } | null;
    };
    expect(second.duplicate_of?.id).toBe(first.batch_id);
    expect(second.duplicate_warning).toMatch(
      /^הקובץ נראה זהה לייבוא מ-\d{2}\/\d{2}\/\d{4} על ידי /,
    );

    const unconfirmed = await api.post(
      `/expenses/import/${second.batch_id!}/confirm`,
      { expected_row_count: 1 },
      { as: ownerAdmin.authUserId },
    );
    expect(errorCode(unconfirmed)).toBe('IMPORT_DUPLICATE_UNCONFIRMED');
    expect(await expenseRows()).toHaveLength(1);

    expectData(
      await api.post(
        `/expenses/import/${second.batch_id!}/confirm`,
        { expected_row_count: 1, confirm_duplicate: true },
        { as: ownerAdmin.authUserId },
      ),
    );
    // A warning, not a block: the person decided, and it is recorded.
    expect(await expenseRows()).toHaveLength(2);
    const { rows } = await pool.query<{ by: string | null; at: Date | null }>(
      `select duplicate_confirmed_by_employee_id as by, duplicate_confirmed_at as at
         from public.excel_import_batches where id = $1`,
      [second.batch_id],
    );
    expect(rows[0]!.by).toBe(ownerAdmin.employeeId);
    expect(rows[0]!.at).not.toBeNull();
  });
});

describe('correcting an expense: a correction row, never an edit (DECISIONS.md section 41)', () => {
  interface Corrected extends ExpenseRow {
    corrects_expense_id: string | null;
    correction_reason: string | null;
    is_void: boolean;
    superseded_by_expense_id: string | null;
    status: string;
  }

  const record = async (as: string, amount: string, categoryId = fuelId): Promise<Corrected> =>
    expectData<Corrected>(
      await api.post(
        '/expenses',
        { category_id: categoryId, date: '2026-09-10', amount, description: 'דלק לטנדר' },
        { as },
      ),
    );

  const correct = (as: string, id: string, body: Record<string, unknown>) =>
    api.post(`/expenses/${id}/correct`, body, { as });

  const totalFor = async (): Promise<string> =>
    expectData<{ total: string }>(
      await api.get('/expenses/totals?from=2026-09-01&to=2026-09-30', {
        as: ownerAdmin.authUserId,
      }),
    ).total;

  it('lets the office correct its own row: both rows stay, only the correction counts', async () => {
    const original = await record(officeStaff.authUserId, '100.00');
    const correction = expectData<Corrected>(
      await correct(officeStaff.authUserId, original.id, {
        reason: 'הוקלד 100 במקום 120',
        category_id: fuelId,
        date: '2026-09-10',
        amount: '120.00',
        description: 'דלק לטנדר',
      }),
    );
    expect(correction).toMatchObject({
      corrects_expense_id: original.id,
      correction_reason: 'הוקלד 100 במקום 120',
      recorded_by_employee_id: officeStaff.employeeId,
      status: 'effective',
      amount: '120.00',
    });

    // Both rows remain, the original marked as replaced.
    const listed = await listAs(ownerAdmin.authUserId);
    const byId = new Map(listed.map((row) => [row.id, row as Corrected]));
    expect(byId.get(original.id)).toMatchObject({
      status: 'superseded',
      superseded_by_expense_id: correction.id,
      amount: '100.00',
    });
    expect(byId.get(correction.id)?.status).toBe('effective');

    // Only the correction counts in the owner's totals: 120, not 220.
    expect(await totalFor()).toBe('120.00');

    // The chain, oldest first, from either row.
    const detail = expectData<{ history: Corrected[] }>(
      await api.get(`/expenses/${original.id}`, { as: ownerAdmin.authUserId }),
    );
    expect(detail.history.map((row) => row.id)).toEqual([original.id, correction.id]);

    const { rows } = await pool.query(
      `select 1 from public.audit_log where action = 'expense.corrected' and entity_id = $1`,
      [correction.id],
    );
    expect(rows).toHaveLength(1);
  });

  it('refuses the office a row somebody else recorded; the owner corrects anything, the latest row only', async () => {
    const colleague = await createEmployee(pool, 'office_staff');
    const original = await record(colleague.authUserId, '50.00');

    const byOther = await correct(officeStaff.authUserId, original.id, {
      reason: 'ניסיון',
      category_id: fuelId,
      date: '2026-09-10',
      amount: '55.00',
    });
    expect(byOther.status).toBe(403);

    const byOwner = expectData<Corrected>(
      await correct(ownerAdmin.authUserId, original.id, {
        reason: 'קבלה נכונה',
        category_id: rentId,
        date: '2026-09-11',
        amount: '60.00',
      }),
    );
    expect(byOwner.recorded_by_employee_id).toBe(ownerAdmin.employeeId);

    // The replaced row cannot be corrected again; the latest can.
    const stale = await correct(ownerAdmin.authUserId, original.id, {
      reason: 'שוב',
      category_id: fuelId,
      date: '2026-09-10',
      amount: '1.00',
    });
    expect(errorCode(stale)).toBe('INVALID_STATUS_TRANSITION');
    expectData(
      await correct(ownerAdmin.authUserId, byOwner.id, {
        reason: 'תיקון נוסף',
        category_id: rentId,
        date: '2026-09-11',
        amount: '65.00',
      }),
    );
    expect(await totalFor()).toBe('65.00');
  });

  it('cancels a row with a void correction: amount zero, out of every total', async () => {
    const original = await record(officeStaff.authUserId, '80.00');
    const voided = expectData<Corrected>(
      await correct(officeStaff.authUserId, original.id, { reason: 'נרשמה פעמיים', void: true }),
    );
    expect(voided).toMatchObject({ is_void: true, amount: '0.00', status: 'void' });
    expect(await totalFor()).toBe('0.00');

    const dashboard = expectData<Record<string, unknown>>(
      await api.get('/financial-dashboard?from=2026-09-01&to=2026-09-30', {
        as: ownerAdmin.authUserId,
      }),
    );
    expect(JSON.stringify(dashboard)).not.toContain('"80.00"');

    const again = await correct(ownerAdmin.authUserId, voided.id, {
      reason: 'להחזיר',
      category_id: fuelId,
      date: '2026-09-10',
      amount: '80.00',
    });
    expect(errorCode(again)).toBe('INVALID_STATUS_TRANSITION');
  });

  it('keeps payroll the owner’s: the office cannot reach it to correct it, nor correct into it', async () => {
    const payrollId = await createPayrollCategory();
    const salary = await record(ownerAdmin.authUserId, '9000.00', payrollId);
    const hidden = await correct(officeStaff.authUserId, salary.id, {
      reason: 'ניסיון',
      category_id: fuelId,
      date: '2026-09-10',
      amount: '1.00',
    });
    expect(hidden.status).toBe(404);

    const own = await record(officeStaff.authUserId, '10.00');
    const intoPayroll = await correct(officeStaff.authUserId, own.id, {
      reason: 'ניסיון',
      category_id: payrollId,
      date: '2026-09-10',
      amount: '10.00',
    });
    expect(intoPayroll.status).toBe(404);

    expectData(
      await correct(ownerAdmin.authUserId, salary.id, {
        reason: 'תלוש מתוקן',
        category_id: payrollId,
        date: '2026-09-10',
        amount: '9100.00',
      }),
    );
  });

  it('never reveals through a superseded row that the owner moved it into payroll', async () => {
    const payrollId = await createPayrollCategory();
    const own = await record(officeStaff.authUserId, '30.00');
    const movedToPayroll = expectData<Corrected>(
      await correct(ownerAdmin.authUserId, own.id, {
        reason: 'שיוך שגוי לקטגוריה',
        category_id: payrollId,
        date: '2026-09-10',
        amount: '30.00',
      }),
    );
    expect(movedToPayroll.category_id).toBe(payrollId);

    // The office recorded this row and can still read it -- but not what it
    // became: no id that would 404 if they tried fetching it directly, and
    // no "superseded" status that would tell them something happened to it.
    const seenByOffice = expectData<Corrected>(
      await api.get(`/expenses/${own.id}`, { as: officeStaff.authUserId }),
    );
    expect(seenByOffice.superseded_by_expense_id).toBeNull();
    expect(seenByOffice.status).toBe('effective');

    const listedByOffice = await listAs(officeStaff.authUserId);
    expect(listedByOffice.find((row) => row.id === own.id)).toMatchObject({
      superseded_by_expense_id: null,
      status: 'effective',
    });

    // The owner sees the truth: superseded, and by which row.
    const seenByOwner = expectData<Corrected>(
      await api.get(`/expenses/${own.id}`, { as: ownerAdmin.authUserId }),
    );
    expect(seenByOwner.superseded_by_expense_id).toBe(movedToPayroll.id);
    expect(seenByOwner.status).toBe('superseded');
  });

  it('is held by the database on every connection: no edit, no correction of another’s row', async () => {
    const original = await record(officeStaff.authUserId, '40.00');
    await expect(
      pool.query(`update public.expenses set amount = 41 where id = $1`, [original.id]),
    ).rejects.toMatchObject({ code: '23001' });

    const colleague = await createEmployee(pool, 'office_staff');
    await expect(
      pool.query(
        `insert into public.expenses
           (category_id, date, amount, recorded_by_employee_id, cost_class, fixed_kind,
            corrects_expense_id, correction_reason)
         values ($1, '2026-09-10', 45, $2, 'fixed', 'overhead', $3, 'ניסיון')`,
        [fuelId, colleague.employeeId, original.id],
      ),
    ).rejects.toMatchObject({ code: '42501' });

    // A correction without a reason is refused.
    await expect(
      pool.query(
        `insert into public.expenses
           (category_id, date, amount, recorded_by_employee_id, cost_class, fixed_kind,
            corrects_expense_id)
         values ($1, '2026-09-10', 45, $2, 'fixed', 'overhead', $3)`,
        [fuelId, officeStaff.employeeId, original.id],
      ),
    ).rejects.toThrow(/expenses_correction_has_reason/);
  });
});
