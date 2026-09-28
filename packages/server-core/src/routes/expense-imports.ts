import { sum, toMoneyString } from '@argaman/business-rules';
import { API_ERROR_CODES, EXPENSE_IMPORTS_BUCKET, MAX_UPLOAD_BYTES } from '@argaman/shared-types';
import {
  confirmExpenseImportSchema,
  listImportBatchesQuerySchema,
  startExpenseImportSchema,
} from '@argaman/shared-validation';
import type {
  ConfirmExpenseImportInput,
  ListImportBatchesQuery,
  StartExpenseImportInput,
} from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { decodeSingleCursor, encodeCursor, toIsoString } from '../pagination.ts';
import { duplicateWarning, sha256Hex } from '../import-duplicates.ts';
import type { DuplicateOf } from '../import-duplicates.ts';
import type { RouteDefinition } from '../router.ts';
import { UnsupportedWorkbookError, parseWorkbook, readExpenseSheet } from '../workbook/index.ts';
import type { ParsedExpenseRow, RowError } from '../workbook/index.ts';

/**
 * The Excel import, exactly as Doc 2 section 12 mandates it:
 *
 *   Upload → Parse → Validate → Preview → Errors → User Confirmation
 *          → Import Transaction → Result Report
 *
 * The rule the flow exists to enforce is its first sentence: a workbook never
 * lands straight in the tables. So every stage is a real state on the batch
 * row, each step refuses to run out of order, and the only step that writes an
 * expense is the last one — inside one transaction, after a person has looked
 * at what it will do and said yes to that specific preview.
 *
 * Three consequences worth stating, because each is a decision the documents
 * leave open and each is resolved the conservative way:
 *
 *   * **All or nothing.** Section 12 names an "Import Transaction", singular,
 *     and Doc 2 section 19.9 requires complex operations to be atomic. A file
 *     with any bad row is not partially imported; it is fixed and re-uploaded.
 *   * **Re-validated inside the transaction.** A category can be retired
 *     between the preview and the confirmation, and importing against a
 *     category that no longer exists would either fail obscurely or write a
 *     dangling row.
 *   * **Nothing is guessed.** A cell the parser cannot read with certainty is
 *     an error a person fixes in the file, never an interpretation.
 */

type BatchStatus = 'uploaded' | 'validated' | 'previewed' | 'confirmed' | 'imported' | 'failed';

interface BatchRow {
  id: string;
  uploaded_by_employee_id: string;
  uploaded_at: Date;
  status: BatchStatus;
  raw_file_path: string;
  original_file_name: string | null;
  row_count: number | null;
  error_report: unknown;
  confirmed_at: Date | null;
  imported_at: Date | null;
  duplicate_of_batch_id: string | null;
  duplicate_of_imported_at: Date | null;
  duplicate_of_imported_by_name: string | null;
  duplicate_confirmed_at: Date | null;
  duplicate_confirmed_by_name: string | null;
}

const BATCH_COLUMNS = `id, uploaded_by_employee_id, uploaded_at, status::text as status,
        raw_file_path, original_file_name, row_count, error_report, confirmed_at, imported_at,
        duplicate_of_batch_id,
        (select d.imported_at from public.excel_import_batches d
          where d.id = excel_import_batches.duplicate_of_batch_id) as duplicate_of_imported_at,
        (select e.full_name from public.excel_import_batches d
           join public.employees e on e.id = d.uploaded_by_employee_id
          where d.id = excel_import_batches.duplicate_of_batch_id) as duplicate_of_imported_by_name,
        duplicate_confirmed_at,
        (select e.full_name from public.employees e
          where e.id = excel_import_batches.duplicate_confirmed_by_employee_id) as duplicate_confirmed_by_name`;

/** The earlier import this file is identical to, if any (DECISIONS.md section 40). */
function duplicateOfBatch(batch: BatchRow): DuplicateOf | null {
  if (batch.duplicate_of_batch_id === null || batch.duplicate_of_imported_at === null) return null;
  return {
    id: batch.duplicate_of_batch_id,
    imported_at: toIsoString(batch.duplicate_of_imported_at),
    imported_by_name: batch.duplicate_of_imported_by_name,
  };
}

async function loadBatch(sql: SqlExecutor, id: string): Promise<BatchRow> {
  const rows = await sql.query<BatchRow>(
    `select ${BATCH_COLUMNS} from public.excel_import_batches where id = $1`,
    [id],
  );
  const batch = rows[0];
  if (batch === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'קובץ הייבוא לא נמצא.');
  }
  return batch;
}

function serialiseBatch(batch: BatchRow) {
  return {
    id: batch.id,
    status: batch.status,
    original_file_name: batch.original_file_name,
    row_count: batch.row_count,
    error_report: batch.error_report,
    uploaded_by_employee_id: batch.uploaded_by_employee_id,
    uploaded_at: toIsoString(batch.uploaded_at),
    confirmed_at: batch.confirmed_at === null ? null : toIsoString(batch.confirmed_at),
    imported_at: batch.imported_at === null ? null : toIsoString(batch.imported_at),
    duplicate_of: duplicateOfBatch(batch),
    duplicate_warning: (() => {
      const duplicate = duplicateOfBatch(batch);
      return duplicate === null ? null : duplicateWarning(duplicate);
    })(),
    duplicate_confirmed_at:
      batch.duplicate_confirmed_at === null ? null : toIsoString(batch.duplicate_confirmed_at),
    duplicate_confirmed_by_name: batch.duplicate_confirmed_by_name,
  };
}

/** The stages a batch may move between. Anything else is refused by name. */
const ALLOWED_NEXT: Readonly<Record<BatchStatus, readonly BatchStatus[]>> = {
  uploaded: ['validated', 'failed'],
  validated: ['previewed', 'failed'],
  previewed: ['confirmed', 'failed'],
  confirmed: ['imported', 'failed'],
  imported: [],
  failed: [],
};

function assertCanMove(batch: BatchRow, to: BatchStatus): void {
  if (!ALLOWED_NEXT[batch.status].includes(to)) {
    throw new ApiError(
      API_ERROR_CODES.INVALID_STATUS_TRANSITION,
      `לא ניתן לעבור משלב "${batch.status}" לשלב "${to}".`,
    );
  }
}

/** The category list the sheet is validated against, as it stands right now. */
async function categoryLookup(sql: SqlExecutor): Promise<{ byName: Map<string, string> }> {
  const rows = await sql.query<{ id: string; name: string }>(
    `select id, name from public.expense_categories where deleted_at is null and is_active`,
  );
  const byName = new Map<string, string>();
  for (const row of rows) byName.set(row.name.trim().toLowerCase(), row.id);
  return { byName };
}

function assertOwnerAdmin(context: { actor: { kind: string } }): void {
  if (context.actor.kind !== 'employee') {
    throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
  }
}

/**
 * Upload — stage one.
 *
 * Registers the batch and hands back somewhere to put the bytes. The row is
 * created first on purpose: an upload abandoned halfway leaves a visible
 * `uploaded` batch that somebody can see and clear, rather than nothing at all.
 */
export const startExpenseImportRoute: RouteDefinition<StartExpenseImportInput, never> = {
  method: 'POST',
  pattern: '/expenses/import',
  bodySchema: startExpenseImportSchema,
  idempotent: true,
  handle: async ({ context, database, storage, body, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'import',
    });
    assertOwnerAdmin(context);

    const employeeId = context.actor.kind === 'employee' ? context.actor.employeeId : null;

    const created = await database.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(
        `insert into public.excel_import_batches
           (uploaded_by_employee_id, original_file_name, raw_file_path, status)
         values ($1, $2, $3, 'uploaded')
         returning id`,
        [employeeId, body.file_name, 'pending'],
      );

      const batchId = rows[0]!.id;
      // The storage key is derived from the id the database just chose, so a
      // caller can never name the path it writes to.
      const path = `batches/${batchId}.${extensionFor(body.declared_mime_type)}`;

      await tx.query(`update public.excel_import_batches set raw_file_path = $2 where id = $1`, [
        batchId,
        path,
      ]);

      return { id: batchId, path };
    });

    const upload =
      storage === null
        ? null
        : await storage.createSignedUploadUrl(
            EXPENSE_IMPORTS_BUCKET,
            created.path,
            body.declared_mime_type,
          );

    return {
      status: 201,
      body: success(
        {
          batch_id: created.id,
          status: 'uploaded',
          upload_path: created.path,
          upload_url: upload?.url ?? null,
          upload_token: upload?.token ?? null,
        },
        meta,
      ),
    };
  },
};

function extensionFor(mimeType: string): string {
  if (mimeType === 'text/csv') return 'csv';
  if (mimeType === 'application/vnd.ms-excel') return 'xls';
  return 'xlsx';
}

interface ParseOutcome {
  batch: BatchRow;
  rows: ParsedExpenseRow[];
  errors: RowError[];
  /** SHA-256 of the file's bytes: how an identical earlier import is recognised. */
  fingerprint: string;
}

/**
 * Parse and Validate — stages two and three.
 *
 * One endpoint because they are one read of the file: parsing that succeeds
 * and validation that fails are the same trip to storage, and splitting them
 * would mean opening the workbook twice.
 *
 * A file with any error ends `failed` with the full list attached. Every row is
 * checked even after the first failure, because somebody fixing a spreadsheet
 * needs the whole list rather than the first line that stopped it.
 */
export const parseExpenseImportRoute: RouteDefinition<never, never> = {
  method: 'POST',
  pattern: '/expenses/import/:id/parse',
  idempotent: true,
  handle: async ({ context, database, storage, params, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'import',
    });
    assertOwnerAdmin(context);

    const batch = await loadBatch(database, params['id']!);
    assertCanMove(batch, 'validated');

    if (storage === null) {
      throw new ApiError(API_ERROR_CODES.INTERNAL_ERROR, 'שירות הקבצים אינו זמין כרגע.', {
        cause: 'no storage port configured',
      });
    }

    const outcome = await readAndValidate(database, storage, batch);

    const failed = outcome.errors.length > 0;
    const nextStatus: BatchStatus = failed ? 'failed' : 'validated';

    // The same bytes imported before? A warning, recorded on the batch.
    const earlier = await database.query<{ id: string }>(
      `select id from public.excel_import_batches
        where file_sha256 = $1 and status = 'imported' and id <> $2
        order by imported_at desc limit 1`,
      [outcome.fingerprint, batch.id],
    );

    await database.query(
      `update public.excel_import_batches
          set status = $2::public.import_batch_status, row_count = $3, error_report = $4::jsonb,
              file_sha256 = $5, duplicate_of_batch_id = $6
        where id = $1`,
      [
        batch.id,
        nextStatus,
        outcome.rows.length,
        JSON.stringify(failed ? { errors: outcome.errors } : null),
        outcome.fingerprint,
        earlier[0]?.id ?? null,
      ],
    );
    const parsed = await loadBatch(database, batch.id);

    return {
      status: 200,
      body: success(
        {
          batch_id: batch.id,
          status: nextStatus,
          row_count: outcome.rows.length,
          error_count: outcome.errors.length,
          errors: outcome.errors,
          duplicate_of: duplicateOfBatch(parsed),
          duplicate_warning:
            duplicateOfBatch(parsed) === null ? null : duplicateWarning(duplicateOfBatch(parsed)!),
        },
        meta,
      ),
    };
  },
};

async function readAndValidate(
  sql: SqlExecutor,
  storage: NonNullable<Parameters<RouteDefinition['handle']>[0]['storage']>,
  batch: BatchRow,
): Promise<ParseOutcome> {
  let bytes: Uint8Array;
  try {
    bytes = await storage.readObject(EXPENSE_IMPORTS_BUCKET, batch.raw_file_path);
  } catch (cause) {
    throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'הקובץ לא הועלה או שאינו זמין.', {
      cause,
    });
  }

  const fingerprint = await sha256Hex(bytes);

  /*
   * The size limit, held where the bytes are read (release gates, item 22).
   * The declared size is the client's claim and the bucket's own limit is a
   * setting of the storage project; neither is this server's check. A file
   * over the limit is refused on the batch, with the reason, before it is
   * opened.
   */
  if (bytes.length > MAX_UPLOAD_BYTES) {
    return {
      batch,
      rows: [],
      errors: [
        {
          row: 0,
          column: 'file',
          code: 'FILE_TOO_LARGE',
          message: `הקובץ גדול מדי. הגודל המרבי הוא ${String(MAX_UPLOAD_BYTES / (1024 * 1024))}MB.`,
        },
      ],
      fingerprint,
    };
  }

  let sheet: string[][];
  try {
    sheet = await parseWorkbook(bytes, mimeFromPath(batch.raw_file_path));
  } catch (cause) {
    const message =
      cause instanceof UnsupportedWorkbookError ? cause.message : 'לא ניתן לקרוא את הקובץ.';
    return {
      batch,
      rows: [],
      errors: [{ row: 0, column: 'file', code: 'UNREADABLE', message }],
      fingerprint,
    };
  }

  const categories = await categoryLookup(sql);
  const result = readExpenseSheet(sheet, categories);
  return { batch, rows: result.rows, errors: result.errors, fingerprint };
}

function mimeFromPath(path: string): string {
  if (path.endsWith('.csv')) return 'text/csv';
  if (path.endsWith('.xls')) return 'application/vnd.ms-excel';
  return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
}

/**
 * Preview and Errors — stages four and five.
 *
 * Shows what would be written and what would not, and records that a person
 * has seen it. That record is what the confirmation step checks: Doc 2 section
 * 12 puts User Confirmation after Preview, so a batch cannot be confirmed
 * without having been previewed.
 */
export const previewExpenseImportRoute: RouteDefinition<never, never> = {
  method: 'POST',
  pattern: '/expenses/import/:id/preview',
  idempotent: true,
  handle: async ({ context, database, storage, params, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'import',
    });
    assertOwnerAdmin(context);

    const batch = await loadBatch(database, params['id']!);
    if (batch.status !== 'validated' && batch.status !== 'previewed') {
      throw new ApiError(
        API_ERROR_CODES.INVALID_STATUS_TRANSITION,
        'יש לאמת את הקובץ לפני הצגת תצוגה מקדימה.',
      );
    }

    if (storage === null) {
      throw new ApiError(API_ERROR_CODES.INTERNAL_ERROR, 'שירות הקבצים אינו זמין כרגע.', {
        cause: 'no storage port configured',
      });
    }

    const outcome = await readAndValidate(database, storage, batch);

    if (batch.status === 'validated') {
      await database.query(
        `update public.excel_import_batches set status = 'previewed' where id = $1`,
        [batch.id],
      );
    }

    return {
      status: 200,
      body: success(
        {
          batch_id: batch.id,
          status: 'previewed',
          row_count: outcome.rows.length,
          error_count: outcome.errors.length,
          errors: outcome.errors,
          // The figure the confirming person is agreeing to.
          total_amount: toMoneyString(sum(outcome.rows.map((row) => row.amount))),
          // "הקובץ נראה זהה לייבוא מ-<תאריך> על ידי <שם>" (DECISIONS.md section 40).
          duplicate_of: duplicateOfBatch(batch),
          duplicate_warning:
            duplicateOfBatch(batch) === null ? null : duplicateWarning(duplicateOfBatch(batch)!),
          rows: outcome.rows.map((row) => ({
            row: row.row,
            category_id: row.categoryId,
            category_name: row.categoryName,
            date: row.date,
            amount: row.amount,
            description: row.description,
          })),
        },
        meta,
      ),
    };
  },
};

/**
 * User Confirmation, Import Transaction and Result Report — the last three
 * stages, and the only ones that write an expense.
 *
 * The file is read and validated again inside the transaction. A category
 * retired between the preview and this moment would otherwise produce a
 * dangling row or an obscure foreign-key failure, and the confirming person
 * would have agreed to something other than what was written.
 */
export const confirmExpenseImportRoute: RouteDefinition<ConfirmExpenseImportInput, never> = {
  method: 'POST',
  pattern: '/expenses/import/:id/confirm',
  bodySchema: confirmExpenseImportSchema,
  idempotent: true,
  handle: async ({ context, database, storage, body, params, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'import',
    });
    assertOwnerAdmin(context);

    const batch = await loadBatch(database, params['id']!);
    assertCanMove(batch, 'confirmed');

    // A warning, not a block: continuing is an explicit decision, recorded.
    const duplicate = duplicateOfBatch(batch);
    if (duplicate !== null && body.confirm_duplicate !== true) {
      throw new ApiError(
        API_ERROR_CODES.IMPORT_DUPLICATE_UNCONFIRMED,
        `${duplicateWarning(duplicate)} כדי לייבא אותו שוב יש לאשר זאת במפורש.`,
      );
    }

    if (storage === null) {
      throw new ApiError(API_ERROR_CODES.INTERNAL_ERROR, 'שירות הקבצים אינו זמין כרגע.', {
        cause: 'no storage port configured',
      });
    }

    const employeeId = context.actor.kind === 'employee' ? context.actor.employeeId : null;

    const report = await database.transaction(async (tx) => {
      const outcome = await readAndValidate(tx, storage, batch);

      if (outcome.errors.length > 0) {
        // Something changed since the preview — a retired category, a replaced
        // file. All or nothing, so nothing.
        await tx.query(
          `update public.excel_import_batches
              set status = 'failed', error_report = $2::jsonb where id = $1`,
          [batch.id, JSON.stringify({ errors: outcome.errors })],
        );
        throw new ApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          'הקובץ אינו תקין עוד. יש לבדוק את השגיאות ולהעלות מחדש.',
        );
      }

      if (outcome.rows.length !== body.expected_row_count) {
        // The confirmation names the preview it agrees with. A different count
        // means the person is confirming something they did not see.
        throw new ApiError(
          API_ERROR_CODES.CONFLICT,
          `הקובץ השתנה מאז התצוגה המקדימה: ${String(outcome.rows.length)} שורות במקום ${String(body.expected_row_count)}.`,
          { field: 'expected_row_count' },
        );
      }

      await tx.query(
        `update public.excel_import_batches
            set status = 'confirmed', confirmed_at = now(), error_report = null
          where id = $1`,
        [batch.id],
      );

      for (const row of outcome.rows) {
        // An imported row takes its category's default classification
        // (DECISIONS.md §41): a workbook has no classification column, and a
        // row is never left unclassified.
        const inserted = await tx.query<{ id: string }>(
          `insert into public.expenses
             (category_id, date, amount, description, source, import_batch_id,
              recorded_by_employee_id, cost_class, fixed_kind)
           select c.id, $2::date, $3::numeric, $4, 'excel_import', $5, $6,
                  c.default_cost_class, c.default_fixed_kind
             from public.expense_categories c
            where c.id = $1
           returning id`,
          [row.categoryId, row.date, row.amount, row.description, batch.id, employeeId],
        );
        if (inserted.length !== 1) {
          // Re-validated just above, so this is a category that vanished in
          // between; all or nothing still holds because the transaction ends.
          throw new Error(`expense import: category ${row.categoryId} disappeared mid-import`);
        }
      }

      await tx.query(
        `update public.excel_import_batches
            set status = 'imported', imported_at = now(), row_count = $2,
                duplicate_confirmed_by_employee_id = case when $3::boolean then $4::uuid end,
                duplicate_confirmed_at = case when $3::boolean then now() end
          where id = $1`,
        [batch.id, outcome.rows.length, duplicate !== null, employeeId],
      );

      if (duplicate !== null) {
        await writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.IMPORT_DUPLICATE_CONFIRMED,
          entityType: 'excel_import_batches',
          entityId: batch.id,
          siteId: null,
          newValue: { duplicate_of_batch_id: duplicate.id, warning: duplicateWarning(duplicate) },
        });
      }

      const total = toMoneyString(sum(outcome.rows.map((row) => row.amount)));

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.EXPENSE_IMPORTED,
        entityType: 'excel_import_batches',
        entityId: batch.id,
        siteId: null,
        newValue: {
          original_file_name: batch.original_file_name,
          rows_imported: outcome.rows.length,
          total_amount: total,
        },
      });

      return { imported: outcome.rows.length, total };
    });

    return {
      status: 200,
      body: success(
        {
          batch_id: batch.id,
          status: 'imported',
          rows_imported: report.imported,
          rows_rejected: 0,
          total_amount: report.total,
          confirmed_by_employee_id: employeeId,
        },
        meta,
      ),
    };
  },
};

export const getExpenseImportRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/expenses/import/:id',
  handle: async ({ context, database, params, meta }) => {
    // The import is management's alone, its history included. Since
    // 2026-09-27 `expenses` (R) also admits the office (DECISIONS.md §41),
    // so the batches are read under the import row, which did not change.
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'import',
    });

    const batch = await loadBatch(database, params['id']!);
    return { status: 200, body: success(serialiseBatch(batch), meta) };
  },
};

export const listExpenseImportsRoute: RouteDefinition<never, ListImportBatchesQuery> = {
  method: 'GET',
  pattern: '/expenses/imports',
  querySchema: listImportBatchesQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    // The import is management's alone, its history included. Since
    // 2026-09-27 `expenses` (R) also admits the office (DECISIONS.md §41),
    // so the batches are read under the import row, which did not change.
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'import',
    });

    const rows = await database.query<BatchRow>(
      `select ${BATCH_COLUMNS} from public.excel_import_batches
        where ($1::text is null or status::text = $1::text)
          and ($2::timestamptz is null or uploaded_at < $2::timestamptz)
        order by uploaded_at desc, id desc
        limit $3`,
      [query.status ?? null, decodeSingleCursor(query.cursor), query.limit],
    );

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? encodeCursor(toIsoString(last.uploaded_at))
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map(serialiseBatch) },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

export const expenseImportRoutes = [
  startExpenseImportRoute,
  listExpenseImportsRoute,
  parseExpenseImportRoute,
  previewExpenseImportRoute,
  confirmExpenseImportRoute,
  getExpenseImportRoute,
];
