import { businessDate } from '@argaman/business-rules';
import { API_ERROR_CODES, EMPLOYEE_ROLES, EMPLOYEE_STATUSES } from '@argaman/shared-types';
import type { IsoDate } from '@argaman/shared-types';
import { nonEmptyText, optionalText, paginationSchema } from '@argaman/shared-validation';
import { z } from 'zod';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import type { SqlExecutor } from '../database.ts';
import { revokeAllDeviceTokens } from '../device-tokens.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { lockIdentityBestEffort } from '../identity.ts';
import type { RouteDefinition } from '../router.ts';
import {
  assignRegularTechnician,
  withdrawEmployeeFromFutureVisits,
} from '../scheduling-service.ts';
import { canonicalServiceArea } from '../service-areas.ts';
import { revokeAllSessions } from '../session.ts';

/**
 * The staff list.
 *
 * PERMISSION_MATRIX.md already grants `employees (R)` to owner_admin,
 * senior_technician and office_staff; this is that row, and nothing more. It
 * exists because assigning a technician to a visit is impossible without a list
 * of technicians to choose from.
 *
 * Only what a dispatcher needs is returned. The auth identity is deliberately
 * absent: nothing in the interface needs it, and a list endpoint is a poor
 * place to hand out account identifiers.
 *
 * Active staff by default, so nobody is offered work after losing access.
 * `status=disabled` is the "מושבתים" list the staff screens show under it,
 * where management re-enables somebody (owner instruction, round 2a item 4,
 * 2026-09-29) — a disabled employee is kept, never deleted, so there is
 * somebody to bring back. Each row says which list it came from.
 */

const listEmployeesQuerySchema = paginationSchema.extend({
  role: z.enum(EMPLOYEE_ROLES).nullish(),
  status: z.enum(EMPLOYEE_STATUSES).nullish(),
});

type ListEmployeesQuery = z.infer<typeof listEmployeesQuerySchema>;

interface EmployeeRow {
  id: string;
  full_name: string;
  role: string;
  status: string;
  phone: string | null;
  territory: string | null;
}

export const listEmployeesRoute: RouteDefinition<never, ListEmployeesQuery> = {
  method: 'GET',
  pattern: '/employees',
  querySchema: listEmployeesQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'employees',
      action: 'read',
    });

    const rows = await database.query<EmployeeRow>(
      `select id, full_name, role::text as role, status::text as status, phone, territory
         from public.employees
        where status::text = $3::text
          and deleted_at is null
          and ($1::text is null or role::text = $1::text)
        order by full_name
        limit $2`,
      [query.role ?? null, query.limit, query.status ?? 'active'],
    );

    return {
      status: 200,
      body: {
        success: true,
        data: { items: rows },
        meta: { ...meta, next_cursor: null },
      },
    };
  },
};

/**
 * Changing what a member of staff may do.
 *
 * `employees` / update, which the matrix annotates "includes role changes" and
 * grants to management alone. Three things can change and each is a decision
 * somebody should be able to find afterwards, so each writes its own audit
 * entry — Doc 2 section 9 lists permission changes among the things the log
 * must cover.
 *
 * The tenant-boundary override can no longer be turned on (owner decision,
 * 2026-09-24, DECISIONS.md section 35). Only `owner_admin` could carry it and
 * `owner_admin` already reads the whole tenant, so it opened nothing, while
 * every audit entry made with it on was marked as an override. Turning it off
 * is still accepted, and logged, so a flag set before cannot get stuck on.
 *
 * Creating a member of staff is not here. An employee row references an auth
 * identity, and issuing one is a Supabase Auth admin operation rather than an
 * insert, so it lives behind the identity boundary in routes/identity.ts.
 *
 * Round 2a item 4 (owner instruction, 2026-09-29): the employee card's
 * "עריכה" corrects the name, the telephone and the service area as well —
 * details, not checks, so unlike the three above they may be corrected on
 * one's own record — and "השבתת עובד" takes a reason. Disabling returns the
 * person's future scheduled visits to "ממתין לשיבוץ" in the same
 * transaction; re-enabling gives them back the unassigned future visits of
 * the sites where they are the regular technician. Nothing is deleted.
 */
const updateEmployeeSchema = z
  .object({
    role: z.enum(EMPLOYEE_ROLES).nullish(),
    status: z.enum(['active', 'disabled']).nullish(),
    tenant_boundary_override_enabled: z.boolean().nullish(),
    /** Absent or null leaves the name as it is; a name cannot be emptied. */
    full_name: nonEmptyText(200, 'שם מלא').nullish(),
    /** Absent leaves it; null or empty clears it. */
    phone: optionalText(40).optional(),
    /** The service area ("אזור שירות"). Absent leaves it; null or empty clears it. */
    territory: optionalText(200).optional(),
    /**
     * Why the status changed. Both screens require it for a disablement; the
     * API still accepts a disablement without one, so an older client keeps
     * working. Recorded in the status change's audit entry.
     */
    status_reason: optionalText(1000),
  })
  .refine(
    (value) =>
      value.role != null ||
      value.status != null ||
      value.tenant_boundary_override_enabled != null ||
      value.full_name != null ||
      value.phone !== undefined ||
      value.territory !== undefined,
    { message: 'לא נשלח שינוי.' },
  );

type UpdateEmployeeInput = z.infer<typeof updateEmployeeSchema>;

/** The details "עריכה" corrects, as they are written on the row. */
type EmployeeDetails = Partial<Record<'full_name' | 'phone' | 'territory', string | null>>;

const UNASSIGNED_BY_DISABLEMENT = 'העובד הושבת — הביקור חזר לממתין לשיבוץ';

/**
 * A re-enabled technician takes back the future visits nobody holds at the
 * sites where they are the regular technician — what the daily roll would
 * give them the next night, given now. Anything the office has meanwhile
 * given somebody else stays with that person.
 */
async function reassignRegularSites(
  sql: SqlExecutor,
  input: { employeeId: string; fromDate: IsoDate },
): Promise<number> {
  const sites = await sql.query<{ id: string }>(
    `select id from public.sites
      where default_technician_id = $1 and deleted_at is null and status = 'active'
      order by id`,
    [input.employeeId],
  );
  let assigned = 0;
  for (const site of sites) {
    assigned += await assignRegularTechnician(sql, {
      siteId: site.id,
      fromDate: input.fromDate,
    });
  }
  return assigned;
}

interface EmployeeRecord {
  id: string;
  full_name: string;
  role: string;
  status: string;
  phone: string | null;
  territory: string | null;
  tenant_boundary_override_enabled: boolean;
}

const EMPLOYEE_COLUMNS = `id, full_name, role::text as role, status::text as status,
        phone, territory, tenant_boundary_override_enabled`;

export const updateEmployeeRoute: RouteDefinition<UpdateEmployeeInput, never> = {
  method: 'PATCH',
  pattern: '/employees/:id',
  bodySchema: updateEmployeeSchema,
  handle: async ({ context, database, identity, log, body, params, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'employees',
      action: 'update',
    });

    const existing = await database.query<EmployeeRecord & { auth_user_id: string }>(
      `select ${EMPLOYEE_COLUMNS}, auth_user_id
         from public.employees where id = $1 and deleted_at is null`,
      [params['id']],
    );
    const employee = existing[0];
    if (employee === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'העובד לא נמצא.');
    }

    const isSelf = context.actor.kind === 'employee' && context.actor.employeeId === employee.id;
    const changesChecks =
      body.role != null || body.status != null || body.tenant_boundary_override_enabled != null;
    if (isSelf && changesChecks) {
      /*
       * Not on yourself.
       *
       * Each of these three changes is a check on the person making it, and a
       * check somebody can apply to themselves is not one. This is the
       * separation the matrix implies by giving the row to management over the
       * staff list rather than to everybody over their own record. One's own
       * name, telephone and service area are details, not checks, and may be
       * corrected (round 2a item 4, 2026-09-29).
       */
      throw new ApiError(API_ERROR_CODES.ROLE_NOT_PERMITTED, 'לא ניתן לשנות תפקיד או מצב של עצמך.');
    }

    if (body.tenant_boundary_override_enabled === true) {
      /*
       * Refused, and recorded as refused (release gates, 2026-09-27, item 9).
       *
       * DECISIONS.md section 35 removed the switch; Doc 2 section 19.18 asks
       * for "תיעוד Audit מלא" of every Super-admin action, and the matrix row
       * says the override is "always logged to audit_log". Nothing changes
       * here, so the entry is the attempt itself: who asked, for whom, and
       * that it was refused. It commits on its own, before the refusal, so a
       * rolled-back request does not take the record with it.
       */
      await database.transaction((tx) =>
        writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.TENANT_BOUNDARY_OVERRIDE_REFUSED,
          entityType: 'employees',
          entityId: employee.id,
          siteId: null,
          previousValue: {
            tenant_boundary_override_enabled: employee.tenant_boundary_override_enabled,
          },
          newValue: { tenant_boundary_override_enabled: true, refused: true },
        }),
      );
      throw new ApiError(
        API_ERROR_CODES.VALIDATION_FAILED,
        'הרשאת גישת-על הוסרה מהמערכת: היא לא פתחה דבר מעבר למה שההנהלה כבר רואה.',
        { field: 'tenant_boundary_override_enabled' },
      );
    }

    const role = body.role ?? employee.role;

    // A flag set before the removal goes off when asked, and also when its
    // holder leaves management: the table refuses that combination, so it goes
    // with the role change rather than failing it.
    const overrideOff =
      employee.tenant_boundary_override_enabled &&
      (body.tenant_boundary_override_enabled === false || role !== 'owner_admin');

    // The details that actually change. The service area is stored in the
    // spelling already in use, as a site's is (service-areas.ts).
    const details: EmployeeDetails = {};
    if (body.full_name != null && body.full_name !== employee.full_name) {
      details.full_name = body.full_name;
    }
    if (body.phone !== undefined && body.phone !== employee.phone) details.phone = body.phone;
    if (body.territory !== undefined) {
      const territory = await canonicalServiceArea(database, body.territory);
      if (territory !== employee.territory) details.territory = territory;
    }
    const statusChanges = body.status != null && body.status !== employee.status;
    const today = businessDate(context.now);

    const outcome = await database.transaction(async (tx) => {
      const rows = await tx.query<EmployeeRecord>(
        `update public.employees
            set role = coalesce($2::public.employee_role, role),
                status = coalesce($3::public.employee_status, status),
                tenant_boundary_override_enabled =
                  case when $4::boolean then false else tenant_boundary_override_enabled end,
                full_name = coalesce($5, full_name),
                phone = case when $6::boolean then $7 else phone end,
                territory = case when $8::boolean then $9 else territory end
          where id = $1 and deleted_at is null
          returning ${EMPLOYEE_COLUMNS}`,
        [
          employee.id,
          body.role ?? null,
          body.status ?? null,
          overrideOff,
          details.full_name ?? null,
          'phone' in details,
          details.phone ?? null,
          'territory' in details,
          details.territory ?? null,
        ],
      );

      if (Object.keys(details).length > 0) {
        await writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.EMPLOYEE_UPDATED,
          entityType: 'employees',
          entityId: employee.id,
          siteId: null,
          previousValue: Object.fromEntries(
            Object.keys(details).map((key) => [key, employee[key as keyof EmployeeDetails]]),
          ),
          newValue: details,
        });
      }

      let visitsUnassigned = 0;
      let visitsAssigned = 0;

      if (body.role != null && body.role !== employee.role) {
        await writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.ROLE_CHANGED,
          entityType: 'employees',
          entityId: employee.id,
          siteId: null,
          previousValue: { role: employee.role },
          newValue: { role: body.role },
        });

        /*
         * Immediate, not from the next request (owner decision, night round
         * 2026-09-28; release gates item 6 left this open). A role change
         * otherwise took effect only when the person's token was next
         * refreshed, so a session already open kept working — under the
         * permissions of a role that no longer applies — for up to its
         * lifetime. Ending every session here is the same mechanism a
         * disablement uses just below, and forces a fresh sign-in that picks
         * up the new role at once.
         */
        await revokeAllSessions(tx, employee.auth_user_id);
      }

      if (statusChanges) {
        await writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.EMPLOYEE_STATUS_CHANGED,
          entityType: 'employees',
          entityId: employee.id,
          siteId: null,
          previousValue: { status: employee.status },
          newValue:
            body.status_reason == null
              ? { status: body.status }
              : { status: body.status, reason: body.status_reason },
        });

        /*
         * Disabling somebody takes their devices with them.
         *
         * Every other door is already closed on the next request: `resolveActor`
         * refuses a disabled account and every RLS helper resolves it to NULL.
         * Push is the exception, because it does not go through either — a
         * queued notification arrives on a lock screen whether or not the
         * account behind it still works. Revoking here is what closes it, and
         * it happens in the same transaction as the status change so the two
         * cannot come apart.
         */
        if (body.status === 'disabled') {
          await revokeAllDeviceTokens(tx, { type: 'employee', id: employee.id });
          // And their sessions (DECISIONS.md §21, "sessions and devices
          // revoked"). Refused already; this is what stops a later re-enable
          // bringing a lost phone's session back to life.
          await revokeAllSessions(tx, employee.auth_user_id);
          /*
           * And their future work (owner instruction, round 2a item 4,
           * 2026-09-29): every scheduled visit from today on that they were
           * sent to goes back to "ממתין לשיבוץ" for the office to give to
           * somebody else. Nobody can do a visit whose technician cannot sign
           * in. The visits are not cancelled; the past is not touched.
           */
          visitsUnassigned = await withdrawEmployeeFromFutureVisits(tx, context, {
            employeeId: employee.id,
            fromDate: today,
            reason:
              body.status_reason == null
                ? UNASSIGNED_BY_DISABLEMENT
                : `${UNASSIGNED_BY_DISABLEMENT}: ${body.status_reason}`,
          });
        } else {
          // Back at work: their regular sites' unassigned future visits
          // return to them at once rather than at the next nightly roll.
          visitsAssigned = await reassignRegularSites(tx, {
            employeeId: employee.id,
            fromDate: today,
          });
        }
      }

      if (overrideOff) {
        await writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.TENANT_BOUNDARY_OVERRIDE_CHANGED,
          entityType: 'employees',
          entityId: employee.id,
          siteId: null,
          previousValue: { tenant_boundary_override_enabled: true },
          newValue: { tenant_boundary_override_enabled: false },
        });
      }

      return { record: rows[0]!, visitsUnassigned, visitsAssigned };
    });

    if (statusChanges) {
      /*
       * After the commit, and best-effort.
       *
       * The row is the primary control and it is already written. Locking the
       * identity at the provider as well is what stops a still-valid token
       * being presented anywhere the database is not consulted, and a
       * provider that is down must not undo a disablement that has happened.
       */
      await lockIdentityBestEffort({
        identity,
        log,
        requestId: context.requestId,
        authUserId: employee.auth_user_id,
        disabled: body.status === 'disabled',
        entityType: 'employees',
        entityId: employee.id,
      });
    }

    return {
      status: 200,
      body: success(
        {
          ...outcome.record,
          // What the status change did to the schedule, for the screen's
          // confirmation line. Present only when the status changed.
          ...(statusChanges
            ? {
                visits_unassigned: outcome.visitsUnassigned,
                visits_assigned: outcome.visitsAssigned,
              }
            : {}),
        },
        meta,
      ),
    };
  },
};

export const employeeRoutes = [listEmployeesRoute, updateEmployeeRoute];
