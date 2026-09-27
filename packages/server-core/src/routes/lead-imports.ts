import { API_ERROR_CODES } from '@argaman/shared-types';
import type { RequestContext } from '@argaman/shared-types';
import {
  confirmLeadImportSchema,
  listLeadImportsQuerySchema,
  previewLeadImportSchema,
} from '@argaman/shared-validation';
import type {
  ConfirmLeadImportInput,
  LeadImportRunStatus,
  ListLeadImportsQuery,
  PreviewLeadImportInput,
} from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { LeadImportConflict, applyLeadImport, planLeadImport } from '../lead-import/index.ts';
import type { LeadImportPlan } from '../lead-import/index.ts';
import { decodeSingleCursor, encodeCursor, toIsoString } from '../pagination.ts';
import { duplicateWarning, sha256Hex } from '../import-duplicates.ts';
import type { DuplicateOf } from '../import-duplicates.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The one-time import from the temporary CRM. `docs/TEMP_CRM_IMPORT_CONTRACT.md`.
 *
 * Two steps and a person between them, the same shape as the expense import:
 *
 *   preview  — the files are read, validated and planned against the database,
 *              and the run is recorded with the files on it. Nothing is written
 *              to the CRM. This is the dry run, and it is not optional: the
 *              confirmation below only exists for a run that was previewed.
 *   confirm  — the stored files are planned again inside one transaction and,
 *              if the plan is still clean and still the one the person saw,
 *              written. All or nothing: one bad row imports nothing.
 *
 * **Management only.** The permission matrix grants `leads (C)` to the office
 * as well, and an import is a create; but the owner confined the import to
 * `owner_admin` (`IMPLEMENTATION_PLAN.md` interpretation 16), so the matrix
 * check is made first and the role check second, and neither is skipped.
 */

interface RunRow {
  id: string;
  run_by_employee_id: string;
  external_source: string;
  leads_file_name: string | null;
  activities_file_name: string | null;
  leads_csv: string;
  activities_csv: string | null;
  status: LeadImportRunStatus;
  summary: unknown;
  row_results: unknown;
  created_at: Date;
  imported_at: Date | null;
  duplicate_of_run_id: string | null;
  duplicate_of_imported_at: Date | null;
  duplicate_of_imported_by_name: string | null;
  duplicate_confirmed_at: Date | null;
  duplicate_confirmed_by_name: string | null;
}

const RUN_COLUMNS = `id, run_by_employee_id, external_source, leads_file_name, activities_file_name,
        leads_csv, activities_csv, status, summary, row_results, created_at, imported_at,
        duplicate_of_run_id,
        (select d.imported_at from public.lead_import_runs d
          where d.id = lead_import_runs.duplicate_of_run_id) as duplicate_of_imported_at,
        (select e.full_name from public.lead_import_runs d
           join public.employees e on e.id = d.run_by_employee_id
          where d.id = lead_import_runs.duplicate_of_run_id) as duplicate_of_imported_by_name,
        duplicate_confirmed_at,
        (select e.full_name from public.employees e
          where e.id = lead_import_runs.duplicate_confirmed_by_employee_id) as duplicate_confirmed_by_name`;

async function loadRun(sql: SqlExecutor, id: string): Promise<RunRow> {
  const rows = await sql.query<RunRow>(
    `select ${RUN_COLUMNS} from public.lead_import_runs where id = $1`,
    [id],
  );
  const run = rows[0];
  if (run === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'ריצת הייבוא לא נמצאה.');
  }
  return run;
}

/** The run without its files: the files are large and were the input, not the outcome. */
function serialiseRun(run: RunRow, includeResults: boolean) {
  return {
    id: run.id,
    status: run.status,
    external_source: run.external_source,
    leads_file_name: run.leads_file_name,
    activities_file_name: run.activities_file_name,
    run_by_employee_id: run.run_by_employee_id,
    summary: run.summary,
    ...(includeResults ? { results: run.row_results } : {}),
    created_at: toIsoString(run.created_at),
    imported_at: run.imported_at === null ? null : toIsoString(run.imported_at),
    /** The same files were imported before (DECISIONS.md section 40): a warning, not a block. */
    duplicate_of: duplicateOf(run),
    duplicate_warning: (() => {
      const duplicate = duplicateOf(run);
      return duplicate === null ? null : duplicateWarning(duplicate);
    })(),
    duplicate_confirmed_at:
      run.duplicate_confirmed_at === null ? null : toIsoString(run.duplicate_confirmed_at),
    duplicate_confirmed_by_name: run.duplicate_confirmed_by_name,
  };
}

function duplicateOf(run: RunRow): DuplicateOf | null {
  if (run.duplicate_of_run_id === null || run.duplicate_of_imported_at === null) return null;
  return {
    id: run.duplicate_of_run_id,
    imported_at: toIsoString(run.duplicate_of_imported_at),
    imported_by_name: run.duplicate_of_imported_by_name,
  };
}

/**
 * A run may be confirmed only from `previewed`, and the refusal says why not.
 *
 * Asked twice: once before any work, so an ordinary second click is refused
 * cheaply, and again inside the confirming transaction with the run locked,
 * which is the check that counts.
 */
function assertConfirmable(status: LeadImportRunStatus): void {
  if (status === 'previewed') return;
  throw new ApiError(
    API_ERROR_CODES.INVALID_STATUS_TRANSITION,
    status === 'imported'
      ? 'הריצה הזו כבר יובאה. לייבוא נוסף יש להעלות את הקבצים מחדש.'
      : 'ריצה שנכשלה אינה ניתנת לאישור. תקנו את הקובץ והעלו אותו מחדש.',
  );
}

function assertImportAuthority(context: RequestContext, action: 'create' | 'read'): string {
  assertAuthorized({
    actor: context.actor,
    tenant: context.tenant,
    resource: 'leads',
    action,
  });
  if (context.actor.kind !== 'employee' || context.actor.role !== 'owner_admin') {
    throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'ייבוא לידים פתוח להנהלה בלבד.');
  }
  return context.actor.employeeId;
}

export const previewLeadImportRoute: RouteDefinition<PreviewLeadImportInput, never> = {
  method: 'POST',
  pattern: '/lead-imports',
  bodySchema: previewLeadImportSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    const employeeId = assertImportAuthority(context, 'create');

    const plan = await planLeadImport(database, {
      externalSource: body.external_source,
      leadsCsv: body.leads_csv,
      activitiesCsv: body.activities_csv ?? null,
    });

    const status: LeadImportRunStatus = plan.summary.can_import ? 'previewed' : 'failed';

    // The same files, byte for byte, imported before? The newest such import.
    const fingerprint = await sha256Hex(
      body.external_source,
      body.leads_csv,
      body.activities_csv ?? '',
    );
    const earlier = await database.query<{ id: string }>(
      `select id from public.lead_import_runs
        where file_sha256 = $1 and status = 'imported'
        order by imported_at desc limit 1`,
      [fingerprint],
    );

    const rows = await database.query<RunRow>(
      `insert into public.lead_import_runs
         (run_by_employee_id, external_source, leads_file_name, activities_file_name,
          leads_csv, activities_csv, status, summary, row_results, file_sha256, duplicate_of_run_id)
       values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11)
       returning ${RUN_COLUMNS}`,
      [
        employeeId,
        body.external_source,
        body.leads_file_name,
        body.activities_file_name,
        body.leads_csv,
        body.activities_csv ?? null,
        status,
        JSON.stringify(plan.summary),
        JSON.stringify(plan.results),
        fingerprint,
        earlier[0]?.id ?? null,
      ],
    );

    return { status: 201, body: success(serialiseRun(rows[0]!, true), meta) };
  },
};

export const confirmLeadImportRoute: RouteDefinition<ConfirmLeadImportInput, never> = {
  method: 'POST',
  pattern: '/lead-imports/:id/confirm',
  bodySchema: confirmLeadImportSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const employeeId = assertImportAuthority(context, 'create');
    const run = await loadRun(database, params['id']!);

    assertConfirmable(run.status);

    // A warning, not a block: continuing is an explicit decision, recorded.
    const duplicate = duplicateOf(run);
    if (duplicate !== null && body.confirm_duplicate !== true) {
      throw new ApiError(
        API_ERROR_CODES.IMPORT_DUPLICATE_UNCONFIRMED,
        `${duplicateWarning(duplicate)} כדי לייבא אותו שוב יש לאשר זאת במפורש.`,
      );
    }

    let outcome: { plan: LeadImportPlan; applied: Awaited<ReturnType<typeof applyLeadImport>> };
    try {
      outcome = await database.transaction(async (tx) => {
        /*
         * The run, locked, and its status read again (QA finding D6).
         *
         * The check above ran outside this transaction. Two confirmations of
         * one run could both pass it: the second then waited for the first
         * to commit and imported the run again — a second audit entry and a
         * second set of writes — or collided with the first's rows and
         * failed with a 500. Locking the run here queues the second behind
         * the first, and it sees `imported` when its turn comes.
         */
        const locked = await tx.query<{ status: LeadImportRunStatus }>(
          `select status from public.lead_import_runs where id = $1 for update`,
          [run.id],
        );
        const current = locked[0];
        if (current === undefined) {
          throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'ריצת הייבוא לא נמצאה.');
        }
        assertConfirmable(current.status);

        // Planned again, here, against what the database holds now. The
        // preview may be hours old; a lead edited by hand since then must
        // refuse the import rather than be overwritten by it.
        const plan = await planLeadImport(tx, {
          externalSource: run.external_source,
          leadsCsv: run.leads_csv,
          activitiesCsv: run.activities_csv,
        });

        if (!plan.summary.can_import) {
          await tx.query(
            `update public.lead_import_runs
                set status = 'failed', summary = $2::jsonb, row_results = $3::jsonb
              where id = $1 and status = 'previewed'`,
            [run.id, JSON.stringify(plan.summary), JSON.stringify(plan.results)],
          );
          throw new ApiError(
            API_ERROR_CODES.VALIDATION_FAILED,
            'הקובץ אינו תקין עוד מול המערכת. בדקו את השגיאות והעלו מחדש.',
          );
        }

        if (plan.summary.leads.total !== body.expected_lead_rows) {
          // The confirmation names the preview it agrees with.
          throw new ApiError(
            API_ERROR_CODES.CONFLICT,
            `הקובץ השתנה מאז התצוגה המקדימה: ${String(plan.summary.leads.total)} שורות במקום ${String(body.expected_lead_rows)}.`,
            { field: 'expected_lead_rows' },
          );
        }

        const applied = await applyLeadImport(tx, context, {
          source: run.external_source,
          importerId: employeeId,
          plan,
        });

        // Conditional as well as locked: a transition that finds the run in
        // any other state writes nothing, and the whole import rolls back.
        const transitioned = await tx.query<{ id: string }>(
          `update public.lead_import_runs
              set status = 'imported', imported_at = now(),
                  summary = $2::jsonb, row_results = $3::jsonb,
                  duplicate_confirmed_by_employee_id = case when $4::boolean then $5::uuid end,
                  duplicate_confirmed_at = case when $4::boolean then now() end
            where id = $1 and status = 'previewed'
            returning id`,
          [
            run.id,
            JSON.stringify({ ...plan.summary, applied }),
            JSON.stringify(plan.results),
            duplicate !== null,
            employeeId,
          ],
        );
        if (transitioned.length !== 1) assertConfirmable('imported');

        if (duplicate !== null) {
          await writeAuditEntry(tx, context, {
            action: AUDIT_ACTIONS.IMPORT_DUPLICATE_CONFIRMED,
            entityType: 'lead_import_runs',
            entityId: run.id,
            newValue: { duplicate_of_run_id: duplicate.id, warning: duplicateWarning(duplicate) },
          });
        }

        await writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.LEAD_IMPORTED,
          entityType: 'lead_import_runs',
          entityId: run.id,
          newValue: {
            external_source: run.external_source,
            leads_file_name: run.leads_file_name,
            activities_file_name: run.activities_file_name,
            ...applied,
            leads_skipped: plan.summary.leads.would_skip,
            activities_skipped: plan.summary.activities.would_skip,
          },
        });

        return { plan, applied };
      });
    } catch (error) {
      if (error instanceof LeadImportConflict) {
        throw new ApiError(
          API_ERROR_CODES.VERSION_CONFLICT,
          `הליד ${error.externalId} עודכן במערכת מאז התצוגה המקדימה. הריצו תצוגה מקדימה מחדש.`,
        );
      }
      // The failed-status update above rolled back with the transaction; the
      // status is written again here so the run says what happened.
      if (error instanceof ApiError && error.code === API_ERROR_CODES.VALIDATION_FAILED) {
        await database.query(
          `update public.lead_import_runs set status = 'failed' where id = $1 and status = 'previewed'`,
          [run.id],
        );
      }
      throw error;
    }

    const refreshed = await loadRun(database, run.id);
    return {
      status: 200,
      body: success({ ...serialiseRun(refreshed, false), applied: outcome.applied }, meta),
    };
  },
};

export const getLeadImportRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/lead-imports/:id',
  handle: async ({ context, database, params, meta }) => {
    assertImportAuthority(context, 'read');
    const run = await loadRun(database, params['id']!);
    return { status: 200, body: success(serialiseRun(run, true), meta) };
  },
};

export const listLeadImportsRoute: RouteDefinition<never, ListLeadImportsQuery> = {
  method: 'GET',
  pattern: '/lead-imports',
  querySchema: listLeadImportsQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertImportAuthority(context, 'read');

    const rows = await database.query<RunRow>(
      `select ${RUN_COLUMNS} from public.lead_import_runs
        where ($1::text is null or status = $1::text)
          and ($2::timestamptz is null or created_at < $2::timestamptz)
        order by created_at desc, id desc
        limit $3`,
      [query.status ?? null, decodeSingleCursor(query.cursor), query.limit],
    );

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? encodeCursor(toIsoString(last.created_at))
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map((row) => serialiseRun(row, false)) },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

export const leadImportRoutes = [
  previewLeadImportRoute,
  listLeadImportsRoute,
  getLeadImportRoute,
  confirmLeadImportRoute,
];
