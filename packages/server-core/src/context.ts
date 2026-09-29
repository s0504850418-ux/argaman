import { API_ERROR_CODES, asBranded } from '@argaman/shared-types';
import type {
  Actor,
  AuthUserId,
  CustomerId,
  CustomerUserId,
  CustomerUserRole,
  EmployeeId,
  EmployeeRole,
  RequestContext,
  SiteId,
  TenantContext,
} from '@argaman/shared-types';

import { customerTenantContext, employeeTenantContext } from './authorization.ts';
import type { SqlExecutor } from './database.ts';
import { ApiError } from './errors.ts';
import { enforceMfa } from './mfa.ts';
import type { MfaGate } from './mfa.ts';
import { assertSessionAlive } from './session.ts';

/**
 * Turning a verified identity into an actor and a tenant scope.
 *
 * API_CONTRACTS.md section 3 puts this before every handler: nothing downstream
 * ever sees a raw token or resolves identity for itself, so there is one place
 * where "who is this and what may they reach" is decided, and one place to get
 * it wrong.
 *
 * Two properties are load-bearing:
 *
 *   * A disabled or soft-deleted account resolves to nothing. The check runs
 *     per request, which is what makes a fired employee's still-valid token
 *     useless on their very next call rather than at their next login.
 *
 *   * An identity is staff or customer, never both. The schema enforces that,
 *     and this reads staff first and then customer, so even a schema that
 *     somehow allowed both could not silently hand a customer staff powers.
 */

interface EmployeeRow {
  id: string;
  role: EmployeeRole;
  full_name: string;
  tenant_boundary_override_enabled: boolean;
  show_demo_data: boolean;
  must_change_password: boolean;
}

interface CustomerUserRow {
  id: string;
  customer_id: string;
  role: CustomerUserRole;
  full_name: string;
}

export async function resolveActor(sql: SqlExecutor, authUserId: string): Promise<Actor> {
  return (await resolveActorWithPreferences(sql, authUserId)).actor;
}

/**
 * The actor, and the viewer's own per-account state read in the same query —
 * the demo-data switch (DECISIONS.md section 42) and the must-change-password
 * flag (section 8) — no request pays a query for either.
 */
export async function resolveActorWithPreferences(
  sql: SqlExecutor,
  authUserId: string,
): Promise<{ actor: Actor; showDemoData: boolean; mustChangePassword: boolean }> {
  const actor = await resolveActorRow(sql, authUserId);
  return actor;
}

async function resolveActorRow(
  sql: SqlExecutor,
  authUserId: string,
): Promise<{ actor: Actor; showDemoData: boolean; mustChangePassword: boolean }> {
  const employees = await sql.query<EmployeeRow>(
    `select id, role, full_name, tenant_boundary_override_enabled, show_demo_data,
            must_change_password
       from public.employees
      where auth_user_id = $1 and status = 'active' and deleted_at is null`,
    [authUserId],
  );

  const employee = employees[0];
  if (employee !== undefined) {
    return {
      actor: {
        kind: 'employee',
        authUserId: asBranded<AuthUserId>(authUserId),
        employeeId: asBranded<EmployeeId>(employee.id),
        role: employee.role,
        fullName: employee.full_name,
        tenantBoundaryOverrideEnabled: employee.tenant_boundary_override_enabled,
      },
      showDemoData: employee.show_demo_data,
      mustChangePassword: employee.must_change_password,
    };
  }

  const customerUsers = await sql.query<CustomerUserRow>(
    `select id, customer_id, role, full_name
       from public.customer_users
      where auth_user_id = $1 and status = 'active' and deleted_at is null`,
    [authUserId],
  );

  const customerUser = customerUsers[0];
  if (customerUser !== undefined) {
    return {
      actor: {
        kind: 'customer_user',
        authUserId: asBranded<AuthUserId>(authUserId),
        customerUserId: asBranded<CustomerUserId>(customerUser.id),
        customerId: asBranded<CustomerId>(customerUser.customer_id),
        role: customerUser.role,
        fullName: customerUser.full_name,
      },
      // A customer sees their own records; demonstration data is Argaman's.
      showDemoData: true,
      // An initial password is a staff mechanism (DECISIONS.md section 8);
      // a customer account is never marked.
      mustChangePassword: false,
    };
  }

  // Authenticated with Supabase but not a known, active user of this system:
  // a deactivated account, or an identity created outside the onboarding flow.
  throw new ApiError(API_ERROR_CODES.ACCOUNT_DISABLED, 'החשבון אינו פעיל במערכת. פנו למשרד.', {
    cause: `no active employee or customer_user for auth user ${authUserId}`,
  });
}

export async function resolveTenantContext(sql: SqlExecutor, actor: Actor): Promise<TenantContext> {
  if (actor.kind === 'employee') {
    // Argaman is one tenant. A technician's narrowing to their own visits is
    // an ownership question, handled per record, not a tenant one.
    return employeeTenantContext();
  }

  const rows = await sql.query<{ id: string }>(
    `select s.id
       from public.sites s
      where s.deleted_at is null
        and (
          ($1 = 'primary_account_owner' and s.customer_id = $2)
          or exists (
            select 1 from public.customer_user_site_access a
             where a.customer_user_id = $3 and a.site_id = s.id
          )
        )`,
    [actor.role, actor.customerId, actor.customerUserId],
  );

  return customerTenantContext(
    actor.customerId,
    rows.map((row) => asBranded<SiteId>(row.id)),
  );
}

export async function buildRequestContext(
  sql: SqlExecutor,
  input: {
    authUserId: string;
    /** The token's session (`session.ts`); a session that has ended is refused first. */
    sessionId?: string | null;
    requestId: string;
    idempotencyKey: string | null;
    now?: Date;
    /** The second-factor gate (mfa.ts). Absent is `aal1` with nothing required. */
    mfa?: MfaGate;
  },
): Promise<RequestContext> {
  await assertSessionAlive(sql, {
    authUserId: input.authUserId,
    sessionId: input.sessionId ?? null,
  });
  const { actor, showDemoData, mustChangePassword } = await resolveActorWithPreferences(
    sql,
    input.authUserId,
  );
  // Before the tenant is resolved: a refused request costs no more than it must.
  const mfa = await enforceMfa(sql, actor, input.mfa);
  const tenant = await resolveTenantContext(sql, actor);

  return {
    requestId: input.requestId,
    actor,
    tenant,
    // The server clock, never a client-supplied timestamp. Cancellation
    // windows and SLA deadlines are decided here, and a device clock is not
    // something a business rule may depend on.
    now: input.now ?? new Date(),
    idempotencyKey: input.idempotencyKey,
    showDemoData,
    mustChangePassword,
    assurance: input.mfa?.assurance ?? 'aal1',
    mfa,
  };
}
