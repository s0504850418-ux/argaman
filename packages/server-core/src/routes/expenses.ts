import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type {
  ExpenseCostClass,
  ExpenseFixedKind,
  RequestContext,
  SiteId,
} from '@argaman/shared-types';
import { sum, toMoneyString } from '@argaman/business-rules';
import {
  createExpenseCategorySchema,
  correctExpenseSchema,
  createExpenseSchema,
  listExpensesQuerySchema,
  updateExpenseCategorySchema,
} from '@argaman/shared-validation';
import type {
  CreateExpenseCategoryInput,
  CorrectExpenseInput,
  CreateExpenseInput,
  ListExpensesQuery,
  UpdateExpenseCategoryInput,
} from '@argaman/shared-validation';
import type { z } from 'zod';

import { assertAuthorized, checkAuthorization } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { ApiError } from '../errors.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import { decodeInstantCursor, nextInstantCursor, toIsoString } from '../pagination.ts';
import type { SqlExecutor } from '../database.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * Expenses — Argaman's own operating costs.
 *
 * Open entry, closed financial view (owner instruction 2026-09-27, part D;
 * DECISIONS.md §41). Every office employee records an expense and reads the
 * list; only management sees totals, and the dashboard figures built on them.
 * The two are separate rights in the matrix — `expenses` (R, C) for the office
 * and management, `expenses` (VF) for management alone — and this file keeps
 * them separate.
 *
 * **Payroll is closed to the office completely.** A salary row is personal
 * information about an employee. Whoever lacks `expenses` (VF) is never shown
 * the payroll category, never shown a row in it by any read here — the list,
 * a filter on it, a read by id — and cannot record into it. The same rule is
 * enforced twice more in the database: RLS hides payroll rows from a direct
 * read, and a trigger refuses a payroll row recorded by anybody but
 * owner_admin, on every connection including this one.
 *
 * Not tenant-scoped: a rent bill or a van service is a cost of the business.
 * A direct cost may name the customer, site or visit it was spent for; that is
 * an attribution for the owner's reckoning, not a charge to anybody.
 *
 * The category list is managed by the owner alone (DECISIONS.md §16). The
 * matrix names no `expense_categories` resource, so the category writes are
 * authorized as the expense action that belongs to management alone —
 * `view_financials` — and the category read as the expense read.
 */

interface ExpenseRow {
  id: string;
  category_id: string;
  category_name: string;
  date: string;
  amount: string;
  description: string | null;
  source: string;
  import_batch_id: string | null;
  recorded_by_employee_id: string;
  recorded_by_name: string;
  created_at: Date;
  cost_class: ExpenseCostClass;
  fixed_kind: ExpenseFixedKind | null;
  customer_id: string | null;
  customer_name: string | null;
  site_id: string | null;
  site_name: string | null;
  visit_id: string | null;
  visit_date: string | null;
  /** DECISIONS.md section 41: the row this one corrects, and why. */
  corrects_expense_id: string | null;
  correction_reason: string | null;
  is_void: boolean;
  /** The correction that replaced this row, if any. */
  superseded_by_expense_id: string | null;
}

/**
 * One row, with the names the screens show beside it: who recorded it (on the
 * row itself, not only in the audit log — owner instruction D.2), and the
 * customer, site and visit a direct cost was attributed to.
 */
/**
 * `includePayrollPlaceholder` is the bound-parameter reference (e.g. `'$2'`)
 * the caller already uses for the main row's own payroll filter — reused
 * here, not re-bound, so the value stays a real parameter rather than
 * interpolated user data.
 *
 * Without it, a non-owner could read `superseded_by_expense_id` on a
 * *non-payroll* row that was later corrected into the payroll category: the
 * id it names would 404 if fetched directly, but its mere presence tells a
 * viewer who should never see payroll that a payroll row exists and which
 * one it is. Found by the 2026-09-27 frozen-docs audit.
 */
function expenseSelect(includePayrollPlaceholder: string): string {
  return `
  select e.id, e.category_id, c.name as category_name, e.date,
         e.amount::text as amount, e.description, e.source::text as source, e.import_batch_id,
         e.recorded_by_employee_id, r.full_name as recorded_by_name, e.created_at,
         e.cost_class::text as cost_class, e.fixed_kind::text as fixed_kind,
         e.customer_id, cu.name as customer_name, e.site_id, s.name as site_name,
         e.visit_id, v.scheduled_date as visit_date,
         e.corrects_expense_id, e.correction_reason, e.is_void,
         (select x.id from public.expenses x
            join public.expense_categories xc on xc.id = x.category_id
           where x.corrects_expense_id = e.id and x.deleted_at is null
             and (${includePayrollPlaceholder}::boolean or not xc.is_payroll)
         ) as superseded_by_expense_id
    from public.expenses e
    join public.expense_categories c on c.id = e.category_id
    join public.employees r on r.id = e.recorded_by_employee_id
    left join public.customers cu on cu.id = e.customer_id
    left join public.sites s on s.id = e.site_id
    left join public.visits v on v.id = e.visit_id`;
}

function serialiseExpense(expense: ExpenseRow) {
  return {
    id: expense.id,
    category_id: expense.category_id,
    category_name: expense.category_name,
    date: expense.date,
    amount: expense.amount,
    description: expense.description,
    source: expense.source,
    import_batch_id: expense.import_batch_id,
    recorded_by_employee_id: expense.recorded_by_employee_id,
    recorded_by_name: expense.recorded_by_name,
    created_at: toIsoString(expense.created_at),
    cost_class: expense.cost_class,
    fixed_kind: expense.fixed_kind,
    customer_id: expense.customer_id,
    customer_name: expense.customer_name,
    site_id: expense.site_id,
    site_name: expense.site_name,
    visit_id: expense.visit_id,
    visit_date: expense.visit_date,
    corrects_expense_id: expense.corrects_expense_id,
    correction_reason: expense.correction_reason,
    is_void: expense.is_void,
    superseded_by_expense_id: expense.superseded_by_expense_id,
    /**
     * effective — counts; superseded — replaced by a correction, kept as
     * history; void — a correction that cancelled the original (counts as 0).
     */
    status:
      expense.superseded_by_expense_id !== null
        ? 'superseded'
        : expense.is_void
          ? 'void'
          : 'effective',
  };
}

/**
 * Whether this caller may see payroll at all.
 *
 * Tied to the financial view rather than to a role name: the owner's rule is
 * that data entry is open and the financial picture is not, and a salary is
 * part of the picture. Today that is owner_admin alone.
 */
function seesPayroll(context: RequestContext): boolean {
  return checkAuthorization({
    actor: context.actor,
    tenant: context.tenant,
    resource: 'expenses',
    action: 'view_financials',
  }).allowed;
}

async function readExpense(
  sql: SqlExecutor,
  expenseId: string,
  includePayroll: boolean,
): Promise<ExpenseRow | undefined> {
  const rows = await sql.query<ExpenseRow>(
    `${expenseSelect('$2')}
      where e.id = $1 and e.deleted_at is null
        and ($2::boolean or not c.is_payroll)`,
    [expenseId, includePayroll],
  );
  return rows[0];
}

export const listExpensesRoute: RouteDefinition<never, ListExpensesQuery> = {
  method: 'GET',
  pattern: '/expenses',
  querySchema: listExpensesQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'read',
    });

    const cursor = decodeInstantCursor(query.cursor);
    const rows = await database.query<ExpenseRow>(
      `${expenseSelect('$1')}
        where e.deleted_at is null${demoFilter(context, 'e')}
          and ($1::boolean or not c.is_payroll)
          and ($2::uuid is null or e.category_id = $2::uuid)
          and ($3::date is null or e.date >= $3::date)
          and ($4::date is null or e.date <= $4::date)
          and ($5::text is null or e.source::text = $5::text)
          and ($6::uuid is null or e.import_batch_id = $6::uuid)
          and ($7::text is null or e.cost_class::text = $7::text)
          and ($8::text is null or e.fixed_kind::text = $8::text)
          and ($9::uuid is null or e.customer_id = $9::uuid)
          and ($10::uuid is null or e.site_id = $10::uuid)
          and ($11::uuid is null or e.visit_id = $11::uuid)
          -- The free-text search (round 2d item 1.3), the same position()
          -- idiom every other list uses. ANDed after the payroll guard above,
          -- so a search never returns an office caller a payroll row.
          and ($15::text is null
               or position(lower($15) in lower(coalesce(e.description, ''))) > 0
               or position(lower($15) in lower(c.name)) > 0
               or position(lower($15) in lower(r.full_name)) > 0
               or position(lower($15) in lower(coalesce(cu.name, ''))) > 0
               or position(lower($15) in lower(coalesce(s.name, ''))) > 0)
          and ($12::timestamptz is null or (e.created_at, e.id) < ($12::timestamptz, $14::uuid))
        order by e.created_at desc, e.id desc
        limit $13`,
      [
        seesPayroll(context),
        query.category_id ?? null,
        query.from ?? null,
        query.to ?? null,
        query.source ?? null,
        query.import_batch_id ?? null,
        query.cost_class ?? null,
        query.fixed_kind ?? null,
        query.customer_id ?? null,
        query.site_id ?? null,
        query.visit_id ?? null,
        cursor?.instant ?? null,
        query.limit,
        cursor?.id ?? null,
        query.q ?? null,
      ],
    );

    const last = rows[rows.length - 1];
    const nextCursor =
      rows.length === query.limit && last !== undefined
        ? await nextInstantCursor(
            database,
            { table: 'public.expenses', column: 'created_at' },
            last.id,
          )
        : null;

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows.map(serialiseExpense) },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

/**
 * One expense.
 *
 * A payroll row read by somebody who may not see payroll is "not found" —
 * the same answer as an id that does not exist, so the refusal does not even
 * confirm the row is there.
 */
export const getExpenseRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/expenses/:id',
  handle: async ({ context, database, params, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'read',
    });

    const includePayroll = seesPayroll(context);
    const expense = await readExpense(database, params['id']!, includePayroll);
    if (expense === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'ההוצאה לא נמצאה.');
    }

    // Every row of the correction chain this row belongs to, oldest first:
    // the original, each correction, and the one that counts (section 41).
    const chainIds = await database.query<{ id: string }>(
      `with recursive back(id, corrects) as (
         select id, corrects_expense_id from public.expenses where id = $1
         union all
         select e.id, e.corrects_expense_id from public.expenses e join back b on e.id = b.corrects
       ),
       forward(id) as (
         select id from public.expenses where id = $1
         union all
         select e.id from public.expenses e join forward f on e.corrects_expense_id = f.id
       )
       select id from back union select id from forward`,
      [expense.id],
    );
    const chain = await database.query<ExpenseRow>(
      `${expenseSelect('$2')}
        where e.id = any($1::uuid[]) and ($2::boolean or not c.is_payroll)
        order by e.created_at, e.id`,
      [chainIds.map((row) => row.id), includePayroll],
    );

    return {
      status: 200,
      body: success({ ...serialiseExpense(expense), history: chain.map(serialiseExpense) }, meta),
    };
  },
};

interface Attribution {
  customerId: string | null;
  siteId: string | null;
  visitId: string | null;
}

/**
 * The customer, site and visit a direct cost names, made whole.
 *
 * A visit names its site and a site its customer, so whatever the caller left
 * out is filled in from the child, and a parent that contradicts its child is
 * refused in words here — the database trigger refuses it too, but as a
 * fault rather than as a sentence somebody can act on.
 */
async function resolveAttribution(
  sql: SqlExecutor,
  body: Pick<CreateExpenseInput, 'customer_id' | 'site_id' | 'visit_id'>,
): Promise<Attribution> {
  let customerId = body.customer_id ?? null;
  let siteId = body.site_id ?? null;
  const visitId = body.visit_id ?? null;

  if (visitId !== null) {
    const visits = await sql.query<{ site_id: string }>(
      `select site_id from public.visits where id = $1 and deleted_at is null`,
      [visitId],
    );
    const visit = visits[0];
    if (visit === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הביקור לא נמצא.', { field: 'visit_id' });
    }
    if (siteId !== null && siteId !== visit.site_id) {
      throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'הביקור שייך לסניף אחר.', {
        field: 'visit_id',
      });
    }
    siteId = visit.site_id;
  }

  if (siteId !== null) {
    const sites = await sql.query<{ customer_id: string }>(
      `select customer_id from public.sites where id = $1 and deleted_at is null`,
      [siteId],
    );
    const site = sites[0];
    if (site === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הסניף לא נמצא.', { field: 'site_id' });
    }
    if (customerId !== null && customerId !== site.customer_id) {
      throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'הסניף שייך ללקוח אחר.', {
        field: 'site_id',
      });
    }
    customerId = site.customer_id;
  } else if (customerId !== null) {
    const customers = await sql.query<{ id: string }>(
      `select id from public.customers where id = $1 and deleted_at is null`,
      [customerId],
    );
    if (customers[0] === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הלקוח לא נמצא.', { field: 'customer_id' });
    }
  }

  return { customerId, siteId, visitId };
}

export const createExpenseRoute: RouteDefinition<CreateExpenseInput, never> = {
  method: 'POST',
  pattern: '/expenses',
  bodySchema: createExpenseSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'create',
    });

    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }
    const employeeId = context.actor.employeeId;
    const includePayroll = seesPayroll(context);

    const categories = await database.query<{
      id: string;
      is_active: boolean;
      is_payroll: boolean;
      default_cost_class: ExpenseCostClass;
      default_fixed_kind: ExpenseFixedKind | null;
    }>(
      `select id, is_active, is_payroll, default_cost_class::text as default_cost_class,
              default_fixed_kind::text as default_fixed_kind
         from public.expense_categories
        where id = $1 and deleted_at is null`,
      [body.category_id],
    );
    const category = categories[0];
    // Payroll does not exist for somebody who may not see it: the same answer
    // as a category that is not there, never "you may not".
    if (category === undefined || (category.is_payroll && !includePayroll)) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הקטגוריה לא נמצאה.');
    }
    if (!category.is_active) {
      // A retired category stays readable on old expenses but takes no new
      // ones, which is the difference between retiring and deleting.
      throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'הקטגוריה אינה פעילה.', {
        field: 'category_id',
      });
    }

    // The classification is required on the row; a request that names none
    // keeps the category's preselection.
    const costClass: ExpenseCostClass = body.cost_class ?? category.default_cost_class;
    const fixedKind: ExpenseFixedKind | null =
      body.cost_class == null ? category.default_fixed_kind : (body.fixed_kind ?? null);

    const attributed = body.customer_id != null || body.site_id != null || body.visit_id != null;
    if (attributed && costClass !== 'direct') {
      throw new ApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        'שיוך ללקוח, לסניף או לביקור אפשרי רק בהוצאה ישירה.',
        {
          field:
            body.visit_id != null ? 'visit_id' : body.site_id != null ? 'site_id' : 'customer_id',
        },
      );
    }

    const created = await database.transaction(async (tx) => {
      const attribution = attributed
        ? await resolveAttribution(tx, body)
        : { customerId: null, siteId: null, visitId: null };

      const inserted = await tx.query<{ id: string }>(
        `insert into public.expenses
           (category_id, date, amount, description, source, recorded_by_employee_id,
            cost_class, fixed_kind, customer_id, site_id, visit_id)
         values ($1, $2::date, $3::numeric, $4, 'manual', $5,
                 $6::public.expense_cost_class, $7::public.expense_fixed_kind, $8, $9, $10)
         returning id`,
        [
          body.category_id,
          body.date,
          body.amount,
          body.description,
          employeeId,
          costClass,
          fixedKind,
          attribution.customerId,
          attribution.siteId,
          attribution.visitId,
        ],
      );

      const expense = (await readExpense(tx, inserted[0]!.id, true))!;

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.EXPENSE_RECORDED,
        entityType: 'expenses',
        entityId: expense.id,
        siteId: attribution.siteId === null ? null : asBranded<SiteId>(attribution.siteId),
        newValue: {
          amount: expense.amount,
          date: expense.date,
          category_id: expense.category_id,
          cost_class: expense.cost_class,
          fixed_kind: expense.fixed_kind,
          customer_id: expense.customer_id,
          site_id: expense.site_id,
          visit_id: expense.visit_id,
        },
      });

      return expense;
    });

    return { status: 201, body: success(serialiseExpense(created), meta) };
  },
};

interface CategoryRow {
  id: string;
  name: string;
  is_active: boolean;
  default_cost_class: ExpenseCostClass;
  default_fixed_kind: ExpenseFixedKind | null;
  is_payroll: boolean;
}

const CATEGORY_COLUMNS = `id, name, is_active, default_cost_class::text as default_cost_class,
       default_fixed_kind::text as default_fixed_kind, is_payroll`;

export const listExpenseCategoriesRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/expense-categories',
  handle: async ({ context, database, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'read',
    });

    // The office is never handed the payroll category, not even its name.
    const rows = await database.query<CategoryRow>(
      `select ${CATEGORY_COLUMNS} from public.expense_categories
        where deleted_at is null and ($1::boolean or not is_payroll)
        order by name`,
      [seesPayroll(context)],
    );

    return {
      status: 200,
      body: { success: true, data: { items: rows }, meta: { ...meta, next_cursor: null } },
    };
  },
};

/** The default classification a category write asks for, made whole. */
function categoryDefaults(body: {
  default_cost_class?: ExpenseCostClass | null | undefined;
  default_fixed_kind?: ExpenseFixedKind | null | undefined;
}): { costClass: ExpenseCostClass; fixedKind: ExpenseFixedKind | null } | null {
  if (body.default_cost_class == null) return null;
  return {
    costClass: body.default_cost_class,
    fixedKind: body.default_cost_class === 'fixed' ? (body.default_fixed_kind ?? null) : null,
  };
}

export const createExpenseCategoryRoute: RouteDefinition<CreateExpenseCategoryInput, never> = {
  method: 'POST',
  pattern: '/expense-categories',
  bodySchema: createExpenseCategorySchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    // Owner-managed (DECISIONS.md §16). `expenses` (C) now includes the
    // office, so the list is written under the one expense action that is
    // still management's alone.
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'view_financials',
    });

    const existing = await database.query<{ id: string }>(
      `select id from public.expense_categories
        where lower(btrim(name)) = lower(btrim($1)) and deleted_at is null`,
      [body.name],
    );
    if (existing[0] !== undefined) {
      throw new ApiError(API_ERROR_CODES.CONFLICT, 'קטגוריה בשם זה כבר קיימת.', { field: 'name' });
    }

    // Nothing named: "other" — fixed, overhead.
    const defaults = categoryDefaults(body) ?? { costClass: 'fixed', fixedKind: 'overhead' };

    // Written with its audit entry, in one transaction (release gates, item
    // 9): the list is owner-managed, and a payroll category decides what the
    // office may see, so who added which category has an answer.
    const created = await database.transaction(async (tx) => {
      const rows = await tx.query<CategoryRow>(
        `insert into public.expense_categories
           (name, default_cost_class, default_fixed_kind, is_payroll)
         values ($1, $2::public.expense_cost_class, $3::public.expense_fixed_kind, $4)
         returning ${CATEGORY_COLUMNS}`,
        [body.name, defaults.costClass, defaults.fixedKind, body.is_payroll ?? false],
      );
      const row = rows[0]!;
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.EXPENSE_CATEGORY_CREATED,
        entityType: 'expense_categories',
        entityId: row.id,
        previousValue: null,
        newValue: row,
      });
      return row;
    });

    return { status: 201, body: success(created, meta) };
  },
};

export const updateExpenseCategoryRoute: RouteDefinition<UpdateExpenseCategoryInput, never> = {
  method: 'PATCH',
  pattern: '/expense-categories/:id',
  bodySchema: updateExpenseCategorySchema,
  handle: async ({ context, database, body, params, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'view_financials',
    });

    const current = await database.query<{ is_payroll: boolean }>(
      `select is_payroll from public.expense_categories where id = $1 and deleted_at is null`,
      [params['id']],
    );
    if (current[0] === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הקטגוריה לא נמצאה.');
    }
    if (current[0].is_payroll && body.is_payroll === false) {
      // "חסומה למשרד לחלוטין": clearing the flag would hand the office every
      // salary row recorded under it. The database refuses it as well.
      throw new ApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        'קטגוריית שכר נשארת חסומה למשרד ואינה הופכת לקטגוריה רגילה.',
        { field: 'is_payroll' },
      );
    }

    if (body.name != null) {
      // The unique index would refuse this anyway, but a constraint violation
      // reaches the caller as an internal error. Saying which name is taken is
      // the difference between a rename they can fix and one that looks broken.
      const clash = await database.query<{ id: string }>(
        `select id from public.expense_categories
          where lower(btrim(name)) = lower(btrim($1)) and deleted_at is null and id <> $2`,
        [body.name, params['id']],
      );
      if (clash[0] !== undefined) {
        throw new ApiError(API_ERROR_CODES.CONFLICT, 'קטגוריה בשם זה כבר קיימת.', {
          field: 'name',
        });
      }
    }

    const defaults = categoryDefaults(body);

    const category = await database.transaction(async (tx) => {
      const before = await tx.query<CategoryRow>(
        `select ${CATEGORY_COLUMNS} from public.expense_categories
          where id = $1 and deleted_at is null`,
        [params['id']],
      );
      const rows = await tx.query<CategoryRow>(
        `update public.expense_categories
            set name = coalesce($2, name),
                is_active = coalesce($3, is_active),
                default_cost_class = case when $4::boolean
                                          then $5::public.expense_cost_class
                                          else default_cost_class end,
                default_fixed_kind = case when $4::boolean
                                          then $6::public.expense_fixed_kind
                                          else default_fixed_kind end,
                is_payroll = is_payroll or coalesce($7::boolean, false)
          where id = $1 and deleted_at is null
          returning ${CATEGORY_COLUMNS}`,
        [
          params['id'],
          body.name ?? null,
          body.is_active ?? null,
          defaults !== null,
          defaults?.costClass ?? null,
          defaults?.fixedKind ?? null,
          body.is_payroll ?? null,
        ],
      );
      const after = rows[0];
      if (after === undefined || before[0] === undefined) return undefined;

      // With what it was before (release gates, item 9): renaming, retiring
      // and, above all, marking a category as payroll change what the office
      // sees, and each is management's decision to answer for.
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.EXPENSE_CATEGORY_UPDATED,
        entityType: 'expense_categories',
        entityId: after.id,
        previousValue: before[0],
        newValue: after,
      });
      return after;
    });

    if (category === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הקטגוריה לא נמצאה.');
    }

    return { status: 200, body: success(category, meta) };
  },
};

/**
 * Expenses summed by category over a window.
 *
 * A summary is the financial view, so it is management's alone: the office
 * records and reads rows, and gets no total of any kind (owner instruction
 * 2026-09-27, part D.1).
 */
export const expenseTotalsRoute: RouteDefinition<never, z.infer<typeof listExpensesQuerySchema>> = {
  method: 'GET',
  pattern: '/expenses/totals',
  querySchema: listExpensesQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'view_financials',
    });

    const rows = await database.query<{
      category_id: string;
      category_name: string;
      total: string;
      count: string;
    }>(
      `select e.category_id, c.name as category_name,
              sum(e.amount)::text as total, count(*)::text as count
         from public.expenses_effective e
         join public.expense_categories c on c.id = e.category_id
        where e.deleted_at is null${demoFilter(context, 'e')}
          and ($1::date is null or e.date >= $1::date)
          and ($2::date is null or e.date <= $2::date)
        group by e.category_id, c.name
        order by c.name`,
      [query.from ?? null, query.to ?? null],
    );

    const byCategory = rows.map((row) => ({
      category_id: row.category_id,
      category_name: row.category_name,
      total: row.total,
      expense_count: Number(row.count),
    }));

    return {
      status: 200,
      body: success(
        {
          from: query.from ?? null,
          to: query.to ?? null,
          by_category: byCategory,
          // Summed from the decimal strings rather than by the database, so
          // one money implementation covers every total the system reports.
          total: toMoneyString(sum(byCategory.map((entry) => entry.total))),
        },
        meta,
      ),
    };
  },
};

/**
 * A correction row (DECISIONS.md section 41, owner, 2026-09-27): not an edit
 * and not a delete. The new row cancels the original and replaces it — or,
 * with `void`, cancels it with nothing in its place — with the reason, who
 * corrected and when. Both rows stay; only the latest counts in any total, the
 * cash flow or the technician hour cost (`expenses_effective`).
 *
 * Who: whoever may record an expense (`expenses` (C)), on a row they recorded
 * themselves; the owner, on any row. Payroll: the owner only. The database
 * holds the same rules on every connection.
 */
export const correctExpenseRoute: RouteDefinition<CorrectExpenseInput, never> = {
  method: 'POST',
  pattern: '/expenses/:id/correct',
  bodySchema: correctExpenseSchema,
  idempotent: true,
  handle: async ({ context, database, body, params, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'create',
    });
    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }
    const employeeId = context.actor.employeeId;
    const includePayroll = seesPayroll(context);

    // Payroll does not exist for somebody who may not see it.
    const original = await readExpense(database, params['id']!, includePayroll);
    if (original === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'ההוצאה לא נמצאה.');
    }
    if (!includePayroll && original.recorded_by_employee_id !== employeeId) {
      throw new ApiError(
        API_ERROR_CODES.ROLE_NOT_PERMITTED,
        'אפשר לתקן רק הוצאה שרשמתם. תיקון של הוצאה אחרת נעשה על ידי ההנהלה.',
      );
    }
    if (original.superseded_by_expense_id !== null) {
      throw new ApiError(
        API_ERROR_CODES.INVALID_STATUS_TRANSITION,
        'ההוצאה הזו כבר תוקנה. יש לתקן את השורה העדכנית.',
      );
    }
    if (original.is_void) {
      throw new ApiError(
        API_ERROR_CODES.INVALID_STATUS_TRANSITION,
        'הוצאה שבוטלה נשארת מבוטלת. אפשר לרשום הוצאה חדשה.',
      );
    }

    const isVoid = body.void === true;
    const categoryId = isVoid ? original.category_id : body.category_id!;
    const categories = await database.query<{
      id: string;
      is_active: boolean;
      is_payroll: boolean;
      default_cost_class: ExpenseCostClass;
      default_fixed_kind: ExpenseFixedKind | null;
    }>(
      `select id, is_active, is_payroll, default_cost_class::text as default_cost_class,
              default_fixed_kind::text as default_fixed_kind
         from public.expense_categories
        where id = $1 and deleted_at is null`,
      [categoryId],
    );
    const category = categories[0];
    if (category === undefined || (category.is_payroll && !includePayroll)) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הקטגוריה לא נמצאה.');
    }
    if (!isVoid && !category.is_active && category.id !== original.category_id) {
      throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'הקטגוריה אינה פעילה.', {
        field: 'category_id',
      });
    }

    const costClass: ExpenseCostClass = isVoid
      ? original.cost_class
      : (body.cost_class ?? category.default_cost_class);
    const fixedKind: ExpenseFixedKind | null = isVoid
      ? original.fixed_kind
      : body.cost_class == null
        ? category.default_fixed_kind
        : (body.fixed_kind ?? null);

    const attributed =
      !isVoid && (body.customer_id != null || body.site_id != null || body.visit_id != null);
    if (attributed && costClass !== 'direct') {
      throw new ApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        'שיוך ללקוח, לסניף או לביקור אפשרי רק בהוצאה ישירה.',
        {
          field:
            body.visit_id != null ? 'visit_id' : body.site_id != null ? 'site_id' : 'customer_id',
        },
      );
    }

    const corrected = await database.transaction(async (tx) => {
      const attribution = isVoid
        ? {
            customerId: original.customer_id,
            siteId: original.site_id,
            visitId: original.visit_id,
          }
        : attributed
          ? await resolveAttribution(tx, body)
          : { customerId: null, siteId: null, visitId: null };

      const inserted = await tx.query<{ id: string }>(
        `insert into public.expenses
           (category_id, date, amount, description, source, recorded_by_employee_id,
            cost_class, fixed_kind, customer_id, site_id, visit_id,
            corrects_expense_id, correction_reason, is_void)
         values ($1, $2::date, $3::numeric, $4, 'manual', $5,
                 $6::public.expense_cost_class, $7::public.expense_fixed_kind, $8, $9, $10,
                 $11, $12, $13)
         returning id`,
        [
          categoryId,
          isVoid ? original.date : body.date,
          isVoid ? '0' : body.amount,
          isVoid ? original.description : body.description,
          employeeId,
          costClass,
          fixedKind,
          attribution.customerId,
          attribution.siteId,
          attribution.visitId,
          original.id,
          body.reason,
          isVoid,
        ],
      );

      const row = (await readExpense(tx, inserted[0]!.id, true))!;

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.EXPENSE_CORRECTED,
        entityType: 'expenses',
        entityId: row.id,
        siteId: row.site_id === null ? null : asBranded<SiteId>(row.site_id),
        previousValue: {
          expense_id: original.id,
          amount: original.amount,
          date: original.date,
          category_id: original.category_id,
        },
        newValue: {
          corrects_expense_id: original.id,
          reason: body.reason,
          void: isVoid,
          amount: row.amount,
          date: row.date,
          category_id: row.category_id,
        },
      });

      return row;
    });

    return { status: 201, body: success(serialiseExpense(corrected), meta) };
  },
};

export const expenseRoutes = [
  expenseTotalsRoute,
  correctExpenseRoute,
  listExpensesRoute,
  createExpenseRoute,
  listExpenseCategoriesRoute,
  createExpenseCategoryRoute,
  updateExpenseCategoryRoute,
];

/**
 * Registered after the import routes: the router takes the first pattern that
 * matches, and `/expenses/:id` would otherwise answer `/expenses/imports`.
 */
export const expenseReadRoutes = [getExpenseRoute];
