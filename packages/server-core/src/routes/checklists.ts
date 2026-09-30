import { businessDate, isAnchoredDueDate, resolveMarkedAt } from '@argaman/business-rules';
import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type { ChecklistItemResult, SiteId } from '@argaman/shared-types';
import {
  createChecklistTemplateSchema,
  recordChecklistSchema,
  updateChecklistTemplateSchema,
} from '@argaman/shared-validation';
import type {
  CreateChecklistTemplateInput,
  RecordChecklistInput,
  UpdateChecklistTemplateInput,
} from '@argaman/shared-validation';

import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { assertAuthorized } from '../authorization.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { toIsoString } from '../pagination.ts';
import { isAssignedToVisit, loadVisit } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * Preventive maintenance checklists.
 *
 * In MVP scope per `ERD.md` section 9 — "now MVP, per latest decision" — and
 * described there in two lines: a template is a name and a list of item
 * labels, and an instance is the per-item outcome filled in during a visit.
 *
 * Two silences in the documents are kept as silences. No document says a
 * checklist must be complete before a visit can close, and none says an item
 * may not be skipped, so nothing here blocks a visit or refuses a partial
 * checklist. `not_applicable` exists in the enum precisely because a
 * technician meets equipment a template did not anticipate.
 *
 * Templates are managed by management and the office, and readable by every
 * employee including a technician — the matrix says so in a note, and the
 * reason is obvious once stated: a person cannot fill in a list they may not
 * read.
 *
 * Filling one in is authorized as `visits` / `update_status`, which is the
 * derived row that lets the assigned technician work their own visit. That is
 * deliberate rather than convenient: writing down what was checked is part of
 * doing the visit, and a separate permission for it would be one the documents
 * do not describe. The office may read a checklist, as they may read the
 * visit, and may not fill one in — they were not there.
 *
 * Instances are editable with no signal (`OFFLINE_SYNC_SPEC.md` section 1), so
 * the write carries the server-owned `version` and the client's change id, and
 * behaves exactly like every other syncable write: version checked first, the
 * server's own state returned on conflict.
 */

interface TemplateRow {
  id: string;
  name: string;
  items: { key: string; label: string }[];
  is_active: boolean;
  created_by_employee_id: string | null;
  created_at: Date;
}

/**
 * One item's outcome as stored. The `marked_*` fields are the signature every
 * write has carried since round 2c (part ד.8): who marked the item and when —
 * the device's time when plausible, the server's otherwise. Optional
 * throughout, because rows written before the fields existed stay valid and
 * are read back exactly as they were.
 */
interface StoredResultEntry {
  result: ChecklistItemResult;
  note?: string | null;
  marked_by_employee_id?: string | null;
  marked_by_name?: string | null;
  marked_at?: string | null;
}

interface InstanceRow {
  id: string;
  visit_id: string;
  template_id: string;
  template_name: string;
  /** The items as they were when this visit's checklist was opened. */
  items: { key: string; label: string }[];
  results: Record<string, StoredResultEntry>;
  completed_at: Date | null;
  completed_by_employee_id: string | null;
  version: number;
  created_at: Date;
}

function serialiseTemplate(row: TemplateRow) {
  return {
    id: row.id,
    name: row.name,
    items: row.items,
    is_active: row.is_active,
    created_by_employee_id: row.created_by_employee_id,
    created_at: toIsoString(row.created_at),
  };
}

function serialiseInstance(row: InstanceRow) {
  return {
    id: row.id,
    visit_id: row.visit_id,
    template_id: row.template_id,
    template_name: row.template_name,
    items: row.items,
    results: row.results,
    completed_at: row.completed_at === null ? null : toIsoString(row.completed_at),
    completed_by_employee_id: row.completed_by_employee_id,
    version: row.version,
    created_at: toIsoString(row.created_at),
  };
}

const INSTANCE_COLUMNS = `i.id, i.visit_id, i.template_id, t.name as template_name,
        coalesce(i.template_items, t.items) as items, i.results,
        i.completed_at, i.completed_by_employee_id, i.version, i.created_at`;

async function loadInstance(sql: SqlExecutor, id: string): Promise<InstanceRow> {
  const rows = await sql.query<InstanceRow>(
    `select ${INSTANCE_COLUMNS}
       from public.visit_checklist_instances i
       join public.maintenance_checklist_templates t on t.id = i.template_id
      where i.id = $1 and i.deleted_at is null`,
    [id],
  );
  const instance = rows[0];
  if (instance === undefined) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'רשימת הבדיקה לא נמצאה.');
  }
  return instance;
}

export const listChecklistTemplatesRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/checklist-templates',
  handle: async ({ context, database, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'maintenance_checklist_templates',
      action: 'read',
    });

    const rows = await database.query<TemplateRow>(
      `select id, name, items, is_active, created_by_employee_id, created_at
         from public.maintenance_checklist_templates
        where deleted_at is null
        order by is_active desc, name`,
    );

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map(serialiseTemplate) },
        meta: { ...meta, next_cursor: null },
      },
    };
  },
};

export const createChecklistTemplateRoute: RouteDefinition<CreateChecklistTemplateInput, never> = {
  method: 'POST',
  pattern: '/checklist-templates',
  bodySchema: createChecklistTemplateSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'maintenance_checklist_templates',
      action: 'create',
    });

    const keys = body.items.map((item) => item.key);
    if (new Set(keys).size !== keys.length) {
      // Two items sharing a key would silently overwrite one another's outcome.
      throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'מזהי הפריטים חייבים להיות ייחודיים.', {
        field: 'items',
      });
    }

    const clash = await database.query<{ id: string }>(
      `select id from public.maintenance_checklist_templates
        where lower(btrim(name)) = lower(btrim($1)) and deleted_at is null`,
      [body.name],
    );
    if (clash[0] !== undefined) {
      throw new ApiError(API_ERROR_CODES.CONFLICT, 'רשימה בשם זה כבר קיימת.', { field: 'name' });
    }

    const employeeId = context.actor.kind === 'employee' ? context.actor.employeeId : null;

    const rows = await database.query<TemplateRow>(
      `insert into public.maintenance_checklist_templates (name, items, created_by_employee_id)
       values ($1, $2::jsonb, $3)
       returning id, name, items, is_active, created_by_employee_id, created_at`,
      [body.name, JSON.stringify(body.items), employeeId],
    );

    return { status: 201, body: success(serialiseTemplate(rows[0]!), meta) };
  },
};

export const updateChecklistTemplateRoute: RouteDefinition<UpdateChecklistTemplateInput, never> = {
  method: 'PATCH',
  pattern: '/checklist-templates/:id',
  bodySchema: updateChecklistTemplateSchema,
  handle: async ({ context, database, body, params, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'maintenance_checklist_templates',
      action: 'update',
    });

    if (body.items != null) {
      const keys = body.items.map((item) => item.key);
      if (new Set(keys).size !== keys.length) {
        throw new ApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          'מזהי הפריטים חייבים להיות ייחודיים.',
          { field: 'items' },
        );
      }
    }

    if (body.name != null) {
      const clash = await database.query<{ id: string }>(
        `select id from public.maintenance_checklist_templates
          where lower(btrim(name)) = lower(btrim($1)) and deleted_at is null and id <> $2`,
        [body.name, params['id']],
      );
      if (clash[0] !== undefined) {
        throw new ApiError(API_ERROR_CODES.CONFLICT, 'רשימה בשם זה כבר קיימת.', { field: 'name' });
      }
    }

    const rows = await database.query<TemplateRow>(
      `update public.maintenance_checklist_templates
          set name = coalesce($2, name),
              items = coalesce($3::jsonb, items),
              is_active = coalesce($4, is_active)
        where id = $1 and deleted_at is null
        returning id, name, items, is_active, created_by_employee_id, created_at`,
      [
        params['id'],
        body.name ?? null,
        body.items == null ? null : JSON.stringify(body.items),
        body.is_active ?? null,
      ],
    );

    const template = rows[0];
    if (template === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'רשימת הבדיקה לא נמצאה.');
    }

    return { status: 200, body: success(serialiseTemplate(template), meta) };
  },
};

export const listVisitChecklistsRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/visits/:id/checklists',
  handle: async ({ context, database, params, meta }) => {
    const visit = await loadVisit(database, params['id']!);

    /*
     * Read as a checklist, not as a visit.
     *
     * `visits` / read would have been the obvious row and is the wrong one: a
     * customer holds it for their own sites, and a checklist is staff-only —
     * the RLS policy grants select to employees alone. Authorizing the filled
     * form under the same row as the blank one keeps the two layers saying the
     * same thing, and adds no permission that did not already exist.
     */
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'maintenance_checklist_templates',
      action: 'read',
    });

    /*
     * And read as this visit, for whose visit it is.
     *
     * The template row is `all` for every member of staff, so on its own it
     * let a technician read the filled checklist of any visit in the company
     * (found 2026-09-27 by tests/permissions/api-route-matrix.test.ts). What
     * was checked on somebody else's job is part of that job: `visits` (R)
     * gives a technician their own visits only, and the RLS policy on
     * visit_checklist_instances already says the same.
     */
    const isAssigned =
      context.actor.kind === 'employee' &&
      (await isAssignedToVisit(database, visit.id, context.actor.employeeId));
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'visits',
      action: 'read',
      siteId: asBranded<SiteId>(visit.site_id),
      ownership: { isOwnRecord: isAssigned },
    });

    const rows = await database.query<InstanceRow>(
      `select ${INSTANCE_COLUMNS}
         from public.visit_checklist_instances i
         join public.maintenance_checklist_templates t on t.id = i.template_id
        where i.visit_id = $1 and i.deleted_at is null
        order by t.name`,
      [visit.id],
    );

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map(serialiseInstance) },
        meta: { ...meta, next_cursor: null },
      },
    };
  },
};

/**
 * Recording what was checked.
 *
 * One endpoint for both the first entry and every later one, because the
 * device makes no distinction: a technician opens a checklist and fills it in,
 * possibly over several minutes and possibly with no signal, and the queue
 * replays whatever it holds. The unique constraint on (visit_id, template_id)
 * is what makes that safe — there is one instance per checklist per visit, and
 * a replay updates it rather than adding a second.
 *
 * Results merge rather than replace. A technician who marks two items and then
 * loses the connection has not un-marked the rest.
 */
export const recordVisitChecklistRoute: RouteDefinition<RecordChecklistInput, never> = {
  method: 'POST',
  pattern: '/visits/:id/checklists',
  bodySchema: recordChecklistSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    const visit = await loadVisit(database, params['id']!);

    const isAssigned =
      context.actor.kind === 'employee' &&
      (await isAssignedToVisit(database, visit.id, context.actor.employeeId));

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'visits',
      action: 'update_status',
      siteId: asBranded<SiteId>(visit.site_id),
      ownership: { isOwnRecord: isAssigned },
    });

    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }
    const employeeId = context.actor.employeeId;

    /*
     * Every item written in THIS call is signed inside the results JSON
     * (round 2c part ד.8): who marked it — id and the name as it reads
     * today — and when. The time is the device's `client_timestamp` when it
     * is plausible (`resolveMarkedAt`), the server's clock otherwise. Merge
     * semantics are untouched: `results || $2::jsonb` still replaces exactly
     * the keys this call carries, so items marked earlier keep their own
     * signatures, and rows from before the fields existed stay as they are.
     */
    const markedAt = resolveMarkedAt(body.client_timestamp, context.now).toISOString();
    const stampedResults = Object.fromEntries(
      Object.entries(body.results).map(([key, entry]) => [
        key,
        {
          ...entry,
          marked_by_employee_id: employeeId,
          marked_by_name: context.actor.fullName,
          marked_at: markedAt,
        },
      ]),
    );

    /*
     * The preventive-maintenance row this write marks, when there is one
     * (round 2d part 2). A template row rides the ordinary instance below; an
     * "other" row writes no instance at all — the completion row is its
     * record (owner condition 2) — so its call carries no item results.
     */
    let planRow: PlanRowForMark | null = null;
    if ((body.plan_row_id ?? null) !== null) {
      const rows = await database.query<PlanRowForMark>(
        `select id, site_id, template_id, equipment_label, quantity,
                anchor_date::text as anchor_date, frequency_months, active
           from public.site_maintenance_plan_rows where id = $1`,
        [body.plan_row_id],
      );
      const row = rows[0];
      if (row === undefined) {
        throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'שורת התחזוקה המונעת לא נמצאה.');
      }
      if (row.site_id !== visit.site_id) {
        throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'שורת התחזוקה המונעת לא נמצאה.');
      }
      if ((row.template_id ?? null) !== (body.template_id ?? null)) {
        throw new ApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          'שורת התחזוקה והרשימה אינן מתאימות זו לזו.',
          { field: 'plan_row_id' },
        );
      }
      if ((body.template_id ?? null) === null && Object.keys(body.results).length > 0) {
        throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'שורת "אחר" נסמנת בוי בלבד.', {
          field: 'results',
        });
      }
      /*
       * The due must be one of the row's anchored cycles — except that the
       * office may have re-anchored the row while the mark sat in a phone's
       * queue, so a past due is taken at its word (condition 1 already keeps
       * it from resurrecting anything marked). Only a future date that no
       * cycle names is refused as garbage.
       */
      const due = body.due_date!;
      if (
        !isAnchoredDueDate(
          { anchor_date: row.anchor_date, frequency_months: row.frequency_months },
          due,
        ) &&
        due > businessDate(context.now)
      ) {
        throw new ApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          'מועד היעד אינו מוכר לשורת התחזוקה הזאת.',
          { field: 'due_date' },
        );
      }
      planRow = row;
    }

    let template: {
      id: string;
      is_active: boolean;
      items: { key: string; label: string }[];
    } | null = null;
    let current: InstanceRow | undefined;
    if ((body.template_id ?? null) !== null) {
      const templates = await database.query<{
        id: string;
        is_active: boolean;
        items: { key: string; label: string }[];
      }>(
        `select id, is_active, items from public.maintenance_checklist_templates
          where id = $1 and deleted_at is null`,
        [body.template_id],
      );
      template = templates[0] ?? null;
      if (template === null) {
        throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'רשימת הבדיקה לא נמצאה.');
      }

      const existing = await database.query<InstanceRow>(
        `select ${INSTANCE_COLUMNS}
           from public.visit_checklist_instances i
           join public.maintenance_checklist_templates t on t.id = i.template_id
          where i.visit_id = $1 and i.template_id = $2 and i.deleted_at is null`,
        [visit.id, body.template_id],
      );
      current = existing[0];

      /*
       * Checked against the items this visit's checklist was opened with, not
       * the template as it stands now (found on the simulated work day,
       * 2026-09-24): a template edited while a visit is open changes the next
       * visit, never this one. A first write takes today's items and keeps them.
       */
      const itemsForVisit = current?.items ?? template.items;
      const known = new Set(itemsForVisit.map((item) => item.key));
      const unknown = Object.keys(body.results).filter((key) => !known.has(key));
      if (unknown.length > 0) {
        throw new ApiError(
          API_ERROR_CODES.VALIDATION_FAILED,
          'רשימת הבדיקה כוללת פריט שאינו קיים ברשימה של הביקור הזה.',
          { field: 'results' },
        );
      }

      if (
        current !== undefined &&
        body.expected_version != null &&
        current.version !== body.expected_version
      ) {
        throw new ApiError(
          API_ERROR_CODES.VERSION_CONFLICT,
          'רשימת הבדיקה עודכנה במקום אחר. רעננו ונסו שוב.',
          {
            current: serialiseInstance(current),
            cause: `expected version ${String(body.expected_version)}, server has ${String(current.version)}`,
          },
        );
      }
    }

    /*
     * One transaction for the instance, the plan row's completion and its
     * audit entry: a mark that commits half-recorded would say two different
     * things to the technician and the owner.
     */
    const outcome = await database.transaction(async (tx) => {
      let instance: InstanceRow | null = null;
      let createdInstance = false;

      if (template !== null) {
        if (current === undefined) {
          const allowRetired = planRow !== null && planRow.template_id === template.id;
          if (!template.is_active && !allowRetired) {
            // A retired template stays readable on the visits that used it and
            // takes no new ones — the same rule expense categories follow. A
            // plan row still pointing at it is the one sanctioned exception:
            // the plan decides what a visit asks for (round 2d part 2).
            throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'רשימת הבדיקה אינה פעילה.', {
              field: 'template_id',
            });
          }

          const rows = await tx.query<{ id: string }>(
            `insert into public.visit_checklist_instances
               (visit_id, template_id, template_items, results, completed_at,
                completed_by_employee_id, client_change_id)
             values ($1, $2, $7::jsonb, $3::jsonb, $4, $5, $6)
             returning id`,
            [
              visit.id,
              template.id,
              JSON.stringify(stampedResults),
              body.completed ? context.now.toISOString() : null,
              body.completed ? employeeId : null,
              body.client_change_id ?? null,
              JSON.stringify(template.items),
            ],
          );
          instance = await loadInstance(tx, rows[0]!.id);
          createdInstance = true;
        } else {
          const updated = await tx.query<{ id: string }>(
            `update public.visit_checklist_instances
                set results = results || $2::jsonb,
                    completed_at = case when $3::boolean then coalesce(completed_at, $4::timestamptz)
                                        else completed_at end,
                    completed_by_employee_id = case when $3::boolean
                                                    then coalesce(completed_by_employee_id, $5)
                                                    else completed_by_employee_id end
              where id = $1 and version = $6
              returning id`,
            [
              current.id,
              JSON.stringify(stampedResults),
              body.completed,
              context.now.toISOString(),
              employeeId,
              current.version,
            ],
          );

          if (updated[0] === undefined) {
            // Another request committed between the check above and this statement.
            throw new ApiError(
              API_ERROR_CODES.VERSION_CONFLICT,
              'רשימת הבדיקה עודכנה במקום אחר. רעננו ונסו שוב.',
              {
                current: serialiseInstance(await loadInstance(tx, current.id)),
                cause: `version moved while updating checklist ${current.id}`,
              },
            );
          }
          instance = await loadInstance(tx, current.id);
        }
      }

      /*
       * The cycle's record (round 2d part 2). Condition 1: a due at or before
       * the row's last completed due is history and records nothing new; the
       * unique (plan_row_id, due_date) makes a second visit's same-day mark
       * an idempotent yes rather than a duplicate.
       */
      let completion: CompletionRecord | null = null;
      let recorded = false;
      if (planRow !== null && body.completed) {
        const due = body.due_date!;
        const lastRows = await tx.query<{ last_due: string | null }>(
          `select max(due_date)::text as last_due
             from public.visit_maintenance_completions where plan_row_id = $1`,
          [planRow.id],
        );
        const lastDue = lastRows[0]?.last_due ?? null;

        if (lastDue === null || due > lastDue) {
          const foundDefect =
            instance !== null &&
            Object.values(instance.results).some((entry) => entry.result === 'fail');
          const inserted = await tx.query<CompletionRecord>(
            `insert into public.visit_maintenance_completions
               (plan_row_id, visit_id, site_id, due_date, completed_by_employee_id,
                completed_at, checklist_instance_id, found_defect, client_change_id)
             values ($1, $2, $3, $4::date, $5, $6::timestamptz, $7, $8, $9)
             on conflict do nothing
             returning ${COMPLETION_COLUMNS}`,
            [
              planRow.id,
              visit.id,
              visit.site_id,
              due,
              employeeId,
              markedAt,
              instance?.id ?? null,
              foundDefect,
              instance === null ? (body.client_change_id ?? null) : null,
            ],
          );
          const fresh = inserted[0];
          if (fresh !== undefined) {
            completion = fresh;
            recorded = true;
            await writeAuditEntry(tx, context, {
              action: AUDIT_ACTIONS.MAINTENANCE_PLAN_ROW_COMPLETED,
              entityType: 'visit_maintenance_completions',
              entityId: fresh.id,
              siteId: asBranded<SiteId>(visit.site_id),
              newValue: {
                plan_row_id: planRow.id,
                equipment_label: planRow.equipment_label,
                due_date: due,
                visit_id: visit.id,
                found_defect: foundDefect,
              },
            });
          }
        }
        if (completion === null) {
          const existing = await tx.query<CompletionRecord>(
            `select ${COMPLETION_COLUMNS}
               from public.visit_maintenance_completions
              where plan_row_id = $1 and due_date = $2::date`,
            [planRow.id, due],
          );
          completion = existing[0] ?? null;
        }
      }

      return { instance, createdInstance, completion, recorded };
    });

    const maintenance =
      planRow === null
        ? {}
        : {
            maintenance_completion:
              outcome.completion === null ? null : serialiseCompletion(outcome.completion),
          };

    if (outcome.instance !== null) {
      return {
        status: outcome.createdInstance ? 201 : 200,
        body: success({ ...serialiseInstance(outcome.instance), ...maintenance }, meta),
      };
    }
    return {
      status: outcome.recorded ? 201 : 200,
      body: success(maintenance, meta),
    };
  },
};

/** The plan row a mark names, as this route needs it. */
interface PlanRowForMark {
  id: string;
  site_id: string;
  template_id: string | null;
  equipment_label: string;
  quantity: number;
  anchor_date: string;
  frequency_months: number;
  active: boolean;
}

interface CompletionRecord {
  id: string;
  plan_row_id: string;
  visit_id: string;
  due_date: string;
  completed_at: Date;
  found_defect: boolean;
  checklist_instance_id: string | null;
}

const COMPLETION_COLUMNS = `id, plan_row_id, visit_id, due_date::text as due_date,
        completed_at, found_defect, checklist_instance_id`;

function serialiseCompletion(row: CompletionRecord) {
  return {
    id: row.id,
    plan_row_id: row.plan_row_id,
    visit_id: row.visit_id,
    due_date: row.due_date,
    completed_at: toIsoString(row.completed_at),
    found_defect: row.found_defect,
    checklist_instance_id: row.checklist_instance_id,
  };
}

export const checklistRoutes = [
  listChecklistTemplatesRoute,
  createChecklistTemplateRoute,
  updateChecklistTemplateRoute,
  listVisitChecklistsRoute,
  recordVisitChecklistRoute,
];
