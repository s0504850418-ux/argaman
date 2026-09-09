import {
  API_ERROR_CODES,
  customerPermissionScope,
  employeePermissionScope,
  isEmployeeActor,
} from '@argaman/shared-types';
import type {
  Actor,
  ApiErrorCode,
  PermissionAction,
  PermissionResource,
  PermissionScope,
  SiteId,
  TenantContext,
} from '@argaman/shared-types';

import { ApiError } from './errors.ts';

/**
 * The API-layer half of PERMISSION_MATRIX.md.
 *
 * RLS is the other half and neither is sufficient alone: a policy that is
 * subtly wrong, or a code path that legitimately runs as service_role and so
 * bypasses RLS entirely, must still hit this check. Every handler calls it
 * before doing anything, and it reads the same matrix table the RLS tests and
 * the generated permission suite read.
 *
 * Three things are decided here, in order, because a later one leaking
 * information about an earlier one is itself a disclosure:
 *
 *   1. Does the role hold this action at all? If not, nothing else is
 *      evaluated — not even whether the record exists.
 *   2. If the role holds it only in own-scope, does the caller actually own
 *      this record?
 *   3. Is the record inside the caller's tenant?
 */

export interface OwnershipFacts {
  /**
   * Whether the actor is personally attached to the record: assigned to the
   * visit, the ticket's technician, the SOS handler, the overage's author.
   * Required whenever the matrix gives the role `own` scope, and computed by
   * the caller because only it knows what "own" means for that record.
   */
  isOwnRecord?: boolean;
}

export interface AuthorizationQuery {
  actor: Actor;
  tenant: TenantContext;
  resource: PermissionResource;
  action: PermissionAction;
  /** The site the record belongs to. Omit for resources with no site. */
  siteId?: SiteId | null;
  ownership?: OwnershipFacts;
}

export type AuthorizationResult =
  | { allowed: true; scope: PermissionScope }
  | { allowed: false; code: ApiErrorCode; reason: string };

export function checkAuthorization(query: AuthorizationQuery): AuthorizationResult {
  const scope = scopeFor(query);

  if (scope === 'none') {
    return {
      allowed: false,
      code: API_ERROR_CODES.ROLE_NOT_PERMITTED,
      reason: `${describeRole(query.actor)} may not ${query.action} ${query.resource}`,
    };
  }

  if (scope === 'own') {
    const isOwn = query.ownership?.isOwnRecord;
    if (isOwn !== true) {
      return {
        allowed: false,
        code: API_ERROR_CODES.FORBIDDEN,
        reason: `${describeRole(query.actor)} may only ${query.action} ${query.resource} they are attached to`,
      };
    }
  }

  const tenantCheck = checkTenant(query);
  if (tenantCheck !== null) return tenantCheck;

  return { allowed: true, scope };
}

/**
 * Throws instead of returning, for the common case inside a handler.
 *
 * The thrown message is deliberately generic. The specific reason goes to the
 * server log through `reason`, never to the caller, so probing the API cannot
 * be used to map out someone else's data.
 */
export function assertAuthorized(query: AuthorizationQuery): PermissionScope {
  const result = checkAuthorization(query);
  if (result.allowed) return result.scope;

  throw new ApiError(result.code, messageFor(result.code), { cause: result.reason });
}

function scopeFor(query: AuthorizationQuery): PermissionScope {
  if (isEmployeeActor(query.actor)) {
    return employeePermissionScope(query.actor.role, query.resource, query.action);
  }
  return customerPermissionScope(query.actor.role, query.resource, query.action);
}

function checkTenant(query: AuthorizationQuery): AuthorizationResult | null {
  const { siteId, tenant, actor } = query;

  // A resource with no site — the staff list, plan templates, the audit log —
  // is bounded by the role check alone.
  if (siteId == null) return null;

  if (tenant.allSites) {
    // Argaman staff operate inside one tenant, so `allSites` is the whole of
    // it. The super-admin override is not what grants this; it exists only to
    // cross a boundary that does not apply here.
    return null;
  }

  if (!tenant.siteIds.includes(siteId)) {
    return {
      allowed: false,
      code: API_ERROR_CODES.CROSS_TENANT_ACCESS_DENIED,
      reason: `${describeRole(actor)} attempted to reach site ${siteId} outside their tenant scope`,
    };
  }

  return null;
}

function describeRole(actor: Actor): string {
  return isEmployeeActor(actor) ? `employee/${actor.role}` : `customer/${actor.role}`;
}

function messageFor(code: ApiErrorCode): string {
  // A cross-tenant refusal borrows the not-found wording, because confirming
  // that the record exists under another customer is itself a disclosure.
  return code === API_ERROR_CODES.CROSS_TENANT_ACCESS_DENIED
    ? 'הפריט המבוקש לא נמצא.'
    : 'אין לך הרשאה לבצע פעולה זו.';
}

/**
 * The tenant scope for an employee: the whole Argaman tenant.
 *
 * A technician's narrowing to their own visits is an ownership question, not a
 * tenant one, and is handled by the `own` scope above. Keeping the two
 * separate matters: conflating them would make a technician's missing
 * assignment look like a cross-tenant breach in the logs.
 */
export function employeeTenantContext(): TenantContext {
  return { allSites: true, siteIds: [], customerId: null };
}

export function customerTenantContext(
  customerId: TenantContext['customerId'],
  siteIds: readonly SiteId[],
): TenantContext {
  return { allSites: false, siteIds, customerId };
}
