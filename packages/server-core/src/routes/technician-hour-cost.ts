import {
  addDaysToIsoDate,
  addMonthsToIsoDate,
  businessLocalToInstant,
  businessMonthBounds,
  secondsToHours,
  sum,
  technicianHourCost,
  toMoneyString,
} from '@argaman/business-rules';
import {
  API_ERROR_CODES,
  TECHNICIAN_HOUR_COST_MIN_FIELD_CREW_EXPENSES,
  TECHNICIAN_HOUR_COST_MIN_WORKED_HOURS,
  asBranded,
} from '@argaman/shared-types';
import type { IsoDate } from '@argaman/shared-types';
import {
  createHourCostOverrideSchema,
  technicianHourCostQuerySchema,
} from '@argaman/shared-validation';
import type {
  CreateHourCostOverrideInput,
  TechnicianHourCostQuery,
} from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { demoFilter } from '../demo.ts';
import { success } from '../http.ts';
import { toIsoString } from '../pagination.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The technician hour cost (owner instruction 2026-09-27, part D.6;
 * DECISIONS.md §41).
 *
 * "עלות שעת טכנאי מחושבת, לא מוזנת": field-crew costs in the month divided by
 * the hours actually worked in it. Worked hours come from completed visits
 * and from SOS calls with both an arrival and a departure — never from the
 * plan. A month under either floor in constants.ts has no number, and says
 * why, rather than a figure that looks reliable and rests on two rows.
 *
 * The owner may type a figure in for a month. It is returned beside the
 * computed one, marked as an input, and never in its place: a screen shows
 * both, or "not enough data" and the input.
 *
 * Read under the financial dashboard, whose figure it is; the input is
 * written under `expenses` (VF). Both are management's alone.
 */

interface OverrideRow {
  id: string;
  period_month: string;
  amount: string;
  reason: string;
  set_by_employee_id: string;
  set_by_name: string;
  set_at: Date;
}

function serialiseOverride(row: OverrideRow) {
  return {
    id: row.id,
    month: row.period_month.slice(0, 7),
    amount: row.amount,
    reason: row.reason,
    set_by_employee_id: row.set_by_employee_id,
    set_by_name: row.set_by_name,
    set_at: toIsoString(row.set_at),
  };
}

/** A month's first and last business dates, and the instants that bound it in Jerusalem. */
function monthWindow(month: string): { from: IsoDate; to: IsoDate; fromAt: string; toAt: string } {
  const from = asBranded<IsoDate>(`${month}-01`);
  const next = addMonthsToIsoDate(from, 1);
  return {
    from,
    to: addDaysToIsoDate(next, -1),
    fromAt: businessLocalToInstant(from).toISOString(),
    toAt: businessLocalToInstant(next).toISOString(),
  };
}

async function readOverrides(sql: SqlExecutor, from: IsoDate): Promise<OverrideRow[]> {
  return sql.query<OverrideRow>(
    `select o.id, o.period_month, o.amount::text as amount, o.reason, o.set_by_employee_id,
            e.full_name as set_by_name, o.set_at
       from public.technician_hour_cost_overrides o
       join public.employees e on e.id = o.set_by_employee_id
      where o.period_month = $1::date
      order by o.set_at desc, o.id desc`,
    [from],
  );
}

export const technicianHourCostRoute: RouteDefinition<never, TechnicianHourCostQuery> = {
  method: 'GET',
  pattern: '/technician-hour-cost',
  querySchema: technicianHourCostQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'financial_dashboard',
      action: 'view_financials',
    });

    // The current month turns over at midnight in Jerusalem, not in UTC.
    const month = query.month ?? businessMonthBounds(context.now).from.slice(0, 7);
    const window = monthWindow(month);

    // Field-crew costs, dated in the month. Every amount is read rather than
    // summed in SQL, so the division runs through the one money implementation.
    const costRows = await database.query<{ amount: string }>(
      `select amount::text as amount
         from public.expenses_effective
        where deleted_at is null${demoFilter(context, 'expenses_effective')}
          and cost_class = 'fixed' and fixed_kind = 'field_crew'
          and date >= $1::date and date <= $2::date`,
      [window.from, window.to],
    );

    // Hours actually worked on visits: completed ones with both clocks, by the
    // Jerusalem date they started on.
    const visitRows = await database.query<{ count: string; seconds: string }>(
      `select count(*)::text as count,
              coalesce(sum(round(extract(epoch from (actual_end_at - actual_start_at)))), 0)::bigint::text
                as seconds
         from public.visits
        where deleted_at is null${demoFilter(context, 'visits')}
          and status = 'completed'
          and actual_start_at is not null and actual_end_at is not null
          and actual_start_at >= $1::timestamptz and actual_start_at < $2::timestamptz`,
      [window.fromAt, window.toAt],
    );

    // And on emergencies: arrival to departure, by the Jerusalem date the
    // technician left. A call with no departure has no worked time to count.
    const sosRows = await database.query<{ count: string; seconds: string }>(
      `select count(*)::text as count,
              coalesce(sum(round(extract(epoch from (technician_departed_at - technician_arrived_at)))), 0)::bigint::text
                as seconds
         from public.sos_requests
        where deleted_at is null${demoFilter(context, 'sos_requests')}
          and technician_arrived_at is not null and technician_departed_at is not null
          and technician_departed_at >= $1::timestamptz and technician_departed_at < $2::timestamptz`,
      [window.fromAt, window.toAt],
    );

    const visits = visitRows[0] ?? { count: '0', seconds: '0' };
    const sos = sosRows[0] ?? { count: '0', seconds: '0' };
    const visitSeconds = BigInt(visits.seconds);
    const sosSeconds = BigInt(sos.seconds);
    const workedSeconds = visitSeconds + sosSeconds;

    const amounts = costRows.map((row) => row.amount);
    const computed = technicianHourCost({ fieldCrewAmounts: amounts, workedSeconds });
    const overrides = (await readOverrides(database, window.from)).map(serialiseOverride);

    return {
      status: 200,
      body: success(
        {
          month,
          from: window.from,
          to: window.to,
          computed,
          derivation: {
            field_crew_total: toMoneyString(sum(amounts)),
            field_crew_expense_count: amounts.length,
            worked_hours: secondsToHours(workedSeconds),
            visit_count: Number(visits.count),
            visit_hours: secondsToHours(visitSeconds),
            sos_count: Number(sos.count),
            sos_hours: secondsToHours(sosSeconds),
          },
          thresholds: {
            min_field_crew_expenses: TECHNICIAN_HOUR_COST_MIN_FIELD_CREW_EXPENSES,
            min_worked_hours: TECHNICIAN_HOUR_COST_MIN_WORKED_HOURS,
          },
          // The input in force: the latest one entered for the month. Every
          // earlier one stays in `overrides`, newest first.
          override: overrides[0] ?? null,
          overrides,
        },
        meta,
      ),
    };
  },
};

export const createHourCostOverrideRoute: RouteDefinition<CreateHourCostOverrideInput, never> = {
  method: 'POST',
  pattern: '/technician-hour-cost/overrides',
  bodySchema: createHourCostOverrideSchema,
  idempotent: true,
  handle: async ({ context, database, body, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'expenses',
      action: 'view_financials',
    });

    if (context.actor.kind !== 'employee') {
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'אין לך הרשאה לבצע פעולה זו.');
    }
    const employeeId = context.actor.employeeId;
    const window = monthWindow(body.month);

    const created = await database.transaction(async (tx) => {
      const inserted = await tx.query<{ id: string }>(
        `insert into public.technician_hour_cost_overrides
           (period_month, amount, reason, set_by_employee_id)
         values ($1::date, $2::numeric, $3, $4)
         returning id`,
        [window.from, body.amount, body.reason, employeeId],
      );
      const id = inserted[0]!.id;
      const row = (await readOverrides(tx, window.from)).find((candidate) => candidate.id === id)!;

      await writeAuditEntry(tx, context, {
        action: AUDIT_ACTIONS.TECHNICIAN_HOUR_COST_OVERRIDDEN,
        entityType: 'technician_hour_cost_overrides',
        entityId: id,
        siteId: null,
        newValue: { month: body.month, amount: row.amount, reason: row.reason },
      });

      return row;
    });

    return { status: 201, body: success(serialiseOverride(created), meta) };
  },
};

export const technicianHourCostRoutes = [technicianHourCostRoute, createHourCostOverrideRoute];
