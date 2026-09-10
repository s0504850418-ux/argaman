import { API_ERROR_CODES } from '@argaman/shared-types';
import { sum, toMoneyString } from '@argaman/business-rules';
import {
  createExpenseCategorySchema,
  createExpenseSchema,
  listExpensesQuerySchema,
  updateExpenseCategorySchema,
} from '@argaman/shared-validation';
import type {
  CreateExpenseCategoryInput,
  CreateExpenseInput,
  ListExpensesQuery,
  UpdateExpenseCategoryInput,
} from '@argaman/shared-validation';
import type { z } from 'zod';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { decodeSingleCursor, encodeCursor, toIsoString } from '../pagination.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * Expenses — Argaman's own operating costs.
 *
 * Not tenant-scoped, and deliberately so: `expenses` in ERD.md section 8 is
 * the one financial table with no `site_id`, because a rent bill or a van
 * service is a cost of the business rather than of a customer. Nothing here
 * takes a site, and none of it is reachable by a customer role.
 *
 * `owner_admin` alone, like every financial row in PERMISSION_MATRIX.md —
 * office_staff explicitly included in the exclusion.
 *
 * The category list is managed under the same authority. The matrix names no
 * `expense_categories` resource, and inventing one would be a permission the
 * documents do not describe; the list exists only to serve expenses, one role
 * holds every expense right, and so the category endpoints are authorized as
 * the expense actions they support.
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
  created_at: Date;
}

const EXPENSE_COLUMNS = `e.id, e.category_id, c.name as category_name, e.date,
        e.amount::text as amount, e.description, e.source::text as source, e.import_batch_id,
        e.recorded_by_employee_id, e.created_at`;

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
    created_at: toIsoString(expense.created_at),
  };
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

    const rows = await database.query<ExpenseRow>(
      `select ${EXPENSE_COLUMNS}
         from public.expenses e
         join public.expense_categories c on c.id = e.category_id
        where e.deleted_at is null
          and ($1::uuid is null or e.category_id = $1::uuid)
          and ($2::date is null or e.date >= $2::date)
          and ($3::date is null or e.date <= $3::date)
          and ($4::text is null or e.source::text = $4::text)
          and ($5::uuid is null or e.import_batch_id = $5::uuid)
          and ($6::timestamptz is null or e.created_at < $6::timestamptz)
        order by e.created_at desc, e.id desc
        limit $7`,
      [
        query.category_id ?? null,
        query.from ?? null,
        query.to ?? null,
        query.source ?? null,
        query.import_batch_id ?? null,
        decodeSingleCursor(query.cursor),
        query.limit,
      ],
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
        data: { items: rows.map(serialiseExpense) },
        meta: { ...meta, next_cursor: nextCursor },
      },
    };
  },
};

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

    const categories = await database.query<{ id: string; is_active: boolean }>(
      `select id, is_active from public.expense_categories
        where id = $1 and deleted_at is null`,
      [body.category_id],
    );
    const category = categories[0];
    if (category === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הקטגוריה לא נמצאה.');
    }
    if (!category.is_active) {
      // A retired category stays readable on old expenses but takes no new
      // ones, which is the difference between retiring and deleting.
      throw new ApiError(API_ERROR_CODES.VALIDATION_FAILED, 'הקטגוריה אינה פעילה.', {
        field: 'category_id',
      });
    }

    const created = await database.transaction(async (tx) => {
      const rows = await tx.query<ExpenseRow>(
        `insert into public.expenses
           (category_id, date, amount, description, source, recorded_by_employee_id)
         values ($1, $2::date, $3::numeric, $4, 'manual', $5)
         returning id, category_id, date, amount::text as amount, description,
                   source::text as source, import_batch_id, recorded_by_employee_id, created_at,
                   (select name from public.expense_categories where id = $1) as category_name`,
        [body.category_id, body.date, body.amount, body.description, employeeId],
      );

      const expense = rows[0]!;

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.EXPENSE_RECORDED,
        entityType: 'expenses',
        entityId: expense.id,
        siteId: null,
        newValue: { amount: expense.amount, date: expense.date, category_id: expense.category_id },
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
}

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

    const rows = await database.query<CategoryRow>(
      `select id, name, is_active from public.expense_categories
        where deleted_at is null order by name`,
    );

    return {
      status: 200,
      body: { success: true, data: { items: rows }, meta: { ...meta, next_cursor: null } },
    };
  },
};

export const createExpenseCategoryRoute: RouteDefinition<CreateExpenseCategoryInput, never> = {
  method: 'POST',
  pattern: '/expense-categories',
  bodySchema: createExpenseCategorySchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'create',
    });

    const existing = await database.query<{ id: string }>(
      `select id from public.expense_categories
        where lower(btrim(name)) = lower(btrim($1)) and deleted_at is null`,
      [body.name],
    );
    if (existing[0] !== undefined) {
      throw new ApiError(API_ERROR_CODES.CONFLICT, 'קטגוריה בשם זה כבר קיימת.', { field: 'name' });
    }

    const rows = await database.query<CategoryRow>(
      `insert into public.expense_categories (name) values ($1)
       returning id, name, is_active`,
      [body.name],
    );

    return { status: 201, body: success(rows[0]!, meta) };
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
      action: 'create',
    });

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

    const rows = await database.query<CategoryRow>(
      `update public.expense_categories
          set name = coalesce($2, name),
              is_active = coalesce($3, is_active)
        where id = $1 and deleted_at is null
        returning id, name, is_active`,
      [params['id'], body.name ?? null, body.is_active ?? null],
    );

    const category = rows[0];
    if (category === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הקטגוריה לא נמצאה.');
    }

    return { status: 200, body: success(category, meta) };
  },
};

/**
 * Expenses summed by category over a window.
 *
 * The only aggregation over expenses the documents make possible: they define
 * the table and its category, and nothing else. No margin, no comparison to
 * revenue, no trend — none of those is defined anywhere, and a dashboard
 * figure nobody specified is a figure nobody can check.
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
         from public.expenses e
         join public.expense_categories c on c.id = e.category_id
        where e.deleted_at is null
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

export const expenseRoutes = [
  expenseTotalsRoute,
  listExpensesRoute,
  createExpenseRoute,
  listExpenseCategoriesRoute,
  createExpenseCategoryRoute,
  updateExpenseCategoryRoute,
];
