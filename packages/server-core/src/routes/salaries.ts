import { add, sum, toMoneyString } from '@argaman/business-rules';
import { API_ERROR_CODES } from '@argaman/shared-types';
import type { RequestContext } from '@argaman/shared-types';
import { recordSalarySchema } from '@argaman/shared-validation';
import type { RecordSalaryInput } from '@argaman/shared-validation';

import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { assertAuthorized } from '../authorization.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * Employee salaries (owner approval 2026-10-01, finding 19: "מאשר משכורות").
 *
 * What each employee costs a month — a global monthly wage, a company car
 * and its cost, free benefit lines — recorded and displayed, nothing more:
 * no expense is created, no hour cost moves, no charge and no report reads
 * these tables. The owner alone, in the matrix (`employee_salaries`), here
 * and in RLS; the figures stay out of the audit entries too, so even a
 * wider audit reader would learn who was updated and when, never how much.
 *
 * History is append-only: a raise is a new record with its own effective
 * date, and the one in force is the newest effective date (ties broken by
 * when it was written). The totals a screen shows are computed here, so no
 * screen adds money up.
 */

interface BenefitRow {
  salary_id?: string;
  description: string;
  amount: string;
}

interface SalaryRecordRow {
  id: string;
  employee_id: string;
  monthly_salary: string;
  car_provided: boolean;
  car_monthly_cost: string | null;
  note: string | null;
  effective_from: string;
  created_at: Date;
}

function totalOf(record: SalaryRecordRow, benefits: readonly BenefitRow[]): string {
  return toMoneyString(
    add(
      record.monthly_salary,
      record.car_monthly_cost ?? '0.00',
      toMoneyString(sum(benefits.map((benefit) => benefit.amount))),
    ),
  );
}

function serialiseRecord(record: SalaryRecordRow, benefits: readonly BenefitRow[]) {
  return {
    id: record.id,
    monthly_salary: record.monthly_salary,
    car_provided: record.car_provided,
    car_monthly_cost: record.car_monthly_cost,
    benefits: benefits.map((benefit) => ({
      description: benefit.description,
      amount: benefit.amount,
    })),
    note: record.note,
    effective_from: record.effective_from,
    /** Salary + car + benefits, computed here: no screen adds money up. */
    total_monthly_cost: totalOf(record, benefits),
  };
}

function assertOwnerOnSalaries(context: RequestContext, action: 'read' | 'create'): void {
  assertAuthorized({
    actor: context.actor,
    tenant: context.tenant,
    resource: 'employee_salaries',
    action,
  });
}

async function benefitsFor(
  sql: SqlExecutor,
  salaryIds: readonly string[],
): Promise<Map<string, BenefitRow[]>> {
  if (salaryIds.length === 0) return new Map();
  const rows = await sql.query<Required<BenefitRow>>(
    `select salary_id, description, amount::text as amount
       from public.employee_salary_benefits
      where salary_id = any($1::uuid[])
      order by created_at, id`,
    [salaryIds],
  );
  const map = new Map<string, BenefitRow[]>();
  for (const row of rows) {
    const list = map.get(row.salary_id) ?? [];
    list.push(row);
    map.set(row.salary_id, list);
  }
  return map;
}

export const listSalariesRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/salaries',
  handle: async ({ context, database, meta }) => {
    assertOwnerOnSalaries(context, 'read');

    // Every active employee, with the record in force: the screen's list is
    // the staff, not the records, so someone not yet entered shows "טרם
    // הוזן" rather than disappearing.
    const employees = await database.query<
      { full_name: string; role: string } & {
        [K in keyof SalaryRecordRow]: SalaryRecordRow[K] | null;
      }
    >(
      `select e.id as employee_id, e.full_name, e.role::text as role,
              s.id, s.monthly_salary::text as monthly_salary, s.car_provided,
              s.car_monthly_cost::text as car_monthly_cost, s.note,
              s.effective_from::text as effective_from, s.created_at
         from public.employees e
         left join lateral (
           select * from public.employee_salaries s
            where s.employee_id = e.id
            order by s.effective_from desc, s.created_at desc
            limit 1
         ) s on true
        where e.status = 'active' and e.deleted_at is null
        order by e.full_name, e.id`,
    );

    const benefits = await benefitsFor(
      database,
      employees.map((row) => row.id).filter((id): id is string => id !== null),
    );

    const items = employees.map((row) => ({
      employee_id: row.employee_id!,
      full_name: row.full_name,
      role: row.role,
      salary:
        row.id === null
          ? null
          : serialiseRecord(row as unknown as SalaryRecordRow, benefits.get(row.id) ?? []),
    }));

    // The owner's headline: what the staff costs a month, over the records
    // in force.
    const monthlyTotal = toMoneyString(
      sum(
        items
          .map((item) => item.salary?.total_monthly_cost)
          .filter((total): total is string => total !== undefined),
      ),
    );

    return {
      status: 200,
      body: success({ items, monthly_total: monthlyTotal }, meta),
    };
  },
};

export const salaryHistoryRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/salaries/:employeeId',
  handle: async ({ context, database, params, meta }) => {
    assertOwnerOnSalaries(context, 'read');

    const employee = await database.query<{ id: string; full_name: string; role: string }>(
      `select id, full_name, role::text as role from public.employees
        where id = $1 and deleted_at is null`,
      [params['employeeId']],
    );
    if (employee[0] === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'העובד לא נמצא.');
    }

    const records = await database.query<SalaryRecordRow>(
      `select id, employee_id, monthly_salary::text as monthly_salary, car_provided,
              car_monthly_cost::text as car_monthly_cost, note,
              effective_from::text as effective_from, created_at
         from public.employee_salaries
        where employee_id = $1
        order by effective_from desc, created_at desc`,
      [employee[0].id],
    );
    const benefits = await benefitsFor(
      database,
      records.map((record) => record.id),
    );

    return {
      status: 200,
      body: success(
        {
          employee: employee[0],
          records: records.map((record) => serialiseRecord(record, benefits.get(record.id) ?? [])),
        },
        meta,
      ),
    };
  },
};

export const recordSalaryRoute: RouteDefinition<RecordSalaryInput, never> = {
  method: 'POST',
  pattern: '/salaries',
  bodySchema: recordSalarySchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    assertOwnerOnSalaries(context, 'create');
    if (context.actor.kind !== 'employee') {
      // Unreachable past the matrix check; asserted for the NOT NULL column.
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }
    const createdBy = context.actor.employeeId;

    const result = await database.transaction(async (tx) => {
      const employee = await tx.query<{ id: string }>(
        `select id from public.employees where id = $1 and deleted_at is null`,
        [body.employee_id],
      );
      if (employee[0] === undefined) {
        throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'העובד לא נמצא.');
      }

      const inserted = await tx.query<SalaryRecordRow>(
        `insert into public.employee_salaries
           (employee_id, monthly_salary, car_provided, car_monthly_cost, note,
            effective_from, created_by_employee_id)
         values ($1, $2::numeric, $3, $4::numeric, $5, $6::date, $7)
         returning id, employee_id, monthly_salary::text as monthly_salary, car_provided,
                   car_monthly_cost::text as car_monthly_cost, note,
                   effective_from::text as effective_from, created_at`,
        [
          body.employee_id,
          body.monthly_salary,
          body.car_provided,
          body.car_provided ? (body.car_monthly_cost ?? null) : null,
          body.note,
          body.effective_from,
          createdBy,
        ],
      );
      const record = inserted[0]!;

      for (const benefit of body.benefits) {
        await tx.query(
          `insert into public.employee_salary_benefits (salary_id, description, amount)
           values ($1, $2, $3::numeric)`,
          [record.id, benefit.description, benefit.amount],
        );
      }

      // Who and when, never how much: the owner asked that the figures stay
      // out of anything a non-owner could ever read.
      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.SALARY_RECORDED,
        entityType: 'employee_salaries',
        entityId: record.id,
        newValue: {
          employee_id: body.employee_id,
          effective_from: body.effective_from,
          car_provided: body.car_provided,
          benefit_lines: body.benefits.length,
        },
      });

      return record;
    });

    return {
      status: 201,
      body: success(
        serialiseRecord(
          result,
          body.benefits.map((benefit) => ({
            description: benefit.description,
            amount: benefit.amount,
          })),
        ),
        meta,
      ),
    };
  },
};

export const salaryRoutes = [listSalariesRoute, salaryHistoryRoute, recordSalaryRoute];
