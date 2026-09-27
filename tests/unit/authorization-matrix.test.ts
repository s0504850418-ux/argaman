import { describe, expect, it } from 'vitest';

import {
  CUSTOMER_PERMISSION_MATRIX,
  CUSTOMER_USER_ROLES,
  EMPLOYEE_PERMISSION_MATRIX,
  EMPLOYEE_ROLES,
} from '@argaman/shared-types';
import type {
  Actor,
  CustomerUserRole,
  EmployeeRole,
  PermissionAction,
  PermissionResource,
  PermissionScope,
  SiteId,
  TenantContext,
} from '@argaman/shared-types';
import {
  ApiError,
  assertAuthorized,
  checkAuthorization,
  customerTenantContext,
  employeeTenantContext,
} from '@argaman/server-core';

/**
 * The API-layer half of PERMISSION_MATRIX.md, generated from the matrix itself.
 *
 * Every row produces a case for every role: a positive one where the matrix
 * grants access, and a negative one where it does not. Because the cases are
 * derived rather than written out, a row added to the matrix without
 * corresponding enforcement fails immediately, and enforcement that quietly
 * exceeds the matrix fails too.
 *
 * The RLS suite proves the same table at the data layer. Both exist on
 * purpose: the checklist requires two independent enforcement points, so that
 * one being wrong is a bug rather than a breach.
 */

const OWN_SITE = 'aaaaaaaa-0000-4000-8000-000000000001' as SiteId;
const OTHER_SITE = 'bbbbbbbb-0000-4000-8000-000000000002' as SiteId;

function employeeActor(role: EmployeeRole): Actor {
  return {
    kind: 'employee',
    authUserId: 'auth-employee' as Actor['authUserId'],
    employeeId: 'employee-1' as never,
    role,
    fullName: `${role} under test`,
    tenantBoundaryOverrideEnabled: false,
  };
}

function customerActor(role: CustomerUserRole): Actor {
  return {
    kind: 'customer_user',
    authUserId: 'auth-customer' as Actor['authUserId'],
    customerUserId: 'customer-user-1' as never,
    customerId: 'customer-1' as never,
    role,
    fullName: `${role} under test`,
  };
}

const employeeTenant: TenantContext = employeeTenantContext();
const customerTenant: TenantContext = customerTenantContext('customer-1' as never, [OWN_SITE]);

function ownershipFor(scope: PermissionScope): { isOwnRecord: boolean } | undefined {
  // A record the actor is attached to. Supplied only where the matrix makes it
  // relevant, so an `all`-scope grant is not accidentally propped up by it.
  return scope === 'own' ? { isOwnRecord: true } : undefined;
}

describe('employee authorization, generated from the matrix', () => {
  for (const entry of EMPLOYEE_PERMISSION_MATRIX) {
    for (const role of EMPLOYEE_ROLES) {
      const scope = entry.scopes[role];
      const label = `${role} / ${entry.resource}.${entry.action}`;

      if (scope === 'none') {
        it(`denies ${label}`, () => {
          const result = checkAuthorization({
            actor: employeeActor(role),
            tenant: employeeTenant,
            resource: entry.resource,
            action: entry.action,
            siteId: OWN_SITE,
            ownership: { isOwnRecord: true },
          });
          expect(result.allowed, `${label} should be denied`).toBe(false);
          if (!result.allowed) {
            expect(result.code).toBe('ROLE_NOT_PERMITTED');
          }
        });
        continue;
      }

      it(`allows ${label} (${scope})`, () => {
        const result = checkAuthorization({
          actor: employeeActor(role),
          tenant: employeeTenant,
          resource: entry.resource,
          action: entry.action,
          siteId: OWN_SITE,
          ...(ownershipFor(scope) ? { ownership: ownershipFor(scope)! } : {}),
        });
        expect(result.allowed, `${label} should be allowed`).toBe(true);
      });

      if (scope === 'own') {
        it(`denies ${label} on a record they are not attached to`, () => {
          const result = checkAuthorization({
            actor: employeeActor(role),
            tenant: employeeTenant,
            resource: entry.resource,
            action: entry.action,
            siteId: OWN_SITE,
            ownership: { isOwnRecord: false },
          });
          expect(result.allowed).toBe(false);
          if (!result.allowed) expect(result.code).toBe('FORBIDDEN');
        });

        it(`denies ${label} when ownership was never established`, () => {
          // A handler that forgets to compute ownership must fail closed, not
          // fall through to allow.
          const result = checkAuthorization({
            actor: employeeActor(role),
            tenant: employeeTenant,
            resource: entry.resource,
            action: entry.action,
            siteId: OWN_SITE,
          });
          expect(result.allowed).toBe(false);
        });
      }
    }
  }
});

describe('customer authorization, generated from the matrix', () => {
  for (const entry of CUSTOMER_PERMISSION_MATRIX) {
    for (const role of CUSTOMER_USER_ROLES) {
      const scope = entry.scopes[role];
      const label = `${role} / ${entry.resource}.${entry.action}`;

      if (scope === 'none') {
        it(`denies ${label}`, () => {
          const result = checkAuthorization({
            actor: customerActor(role),
            tenant: customerTenant,
            resource: entry.resource,
            action: entry.action,
            siteId: OWN_SITE,
          });
          expect(result.allowed, `${label} should be denied`).toBe(false);
        });
        continue;
      }

      it(`allows ${label} on their own site`, () => {
        const result = checkAuthorization({
          actor: customerActor(role),
          tenant: customerTenant,
          resource: entry.resource,
          action: entry.action,
          siteId: OWN_SITE,
          ...(ownershipFor(scope) ? { ownership: ownershipFor(scope)! } : {}),
        });
        expect(result.allowed, `${label} should be allowed`).toBe(true);
      });

      it(`denies ${label} on another customer's site`, () => {
        const result = checkAuthorization({
          actor: customerActor(role),
          tenant: customerTenant,
          resource: entry.resource,
          action: entry.action,
          siteId: OTHER_SITE,
          ...(ownershipFor(scope) ? { ownership: ownershipFor(scope)! } : {}),
        });
        expect(result.allowed, `${label} must not cross the tenant boundary`).toBe(false);
        if (!result.allowed) {
          expect(result.code).toBe('CROSS_TENANT_ACCESS_DENIED');
        }
      });
    }
  }
});

describe('actions outside the matrix', () => {
  const UNLISTED: readonly [PermissionResource, PermissionAction][] = [
    ['audit_log', 'create'],
    ['charges', 'delete'],
    ['sites', 'import'],
    ['internal_notes', 'approve_customer'],
  ];

  it.each(UNLISTED)('denies %s.%s to every employee role', (resource, action) => {
    for (const role of EMPLOYEE_ROLES) {
      const result = checkAuthorization({
        actor: employeeActor(role),
        tenant: employeeTenant,
        resource,
        action,
        siteId: OWN_SITE,
        ownership: { isOwnRecord: true },
      });
      expect(result.allowed, `${role} must not hold ${resource}.${action}`).toBe(false);
    }
  });

  it.each(UNLISTED)('denies %s.%s to every customer role', (resource, action) => {
    for (const role of CUSTOMER_USER_ROLES) {
      const result = checkAuthorization({
        actor: customerActor(role),
        tenant: customerTenant,
        resource,
        action,
        siteId: OWN_SITE,
      });
      expect(result.allowed).toBe(false);
    }
  });
});

describe('what a refusal tells the caller', () => {
  it('does not confirm that a cross-tenant record exists', () => {
    let thrown: unknown;
    try {
      assertAuthorized({
        actor: customerActor('primary_account_owner'),
        tenant: customerTenant,
        resource: 'tickets',
        action: 'read',
        siteId: OTHER_SITE,
      });
    } catch (error) {
      thrown = error;
    }

    expect(ApiError.isApiError(thrown)).toBe(true);
    const apiError = thrown as ApiError;
    expect(apiError.code).toBe('CROSS_TENANT_ACCESS_DENIED');
    // The same wording a genuine miss produces, so probing reveals nothing.
    expect(apiError.message).toBe('הפריט המבוקש לא נמצא.');
  });

  it('keeps the specific reason out of the message and in the cause', () => {
    try {
      assertAuthorized({
        actor: employeeActor('technician'),
        tenant: employeeTenant,
        resource: 'charges',
        action: 'read',
        siteId: OWN_SITE,
      });
      expect.unreachable('technician must not read charges');
    } catch (error) {
      const apiError = error as ApiError;
      expect(apiError.message).not.toContain('charges');
      expect(String(apiError.cause)).toContain('charges');
    }
  });
});

describe('financial authorization, stated directly', () => {
  // These duplicate cases the generated suite already covers. They are here
  // because they are the rules most costly to get wrong, and a reader
  // reviewing the money path should find them without reconstructing the
  // generator.
  it('lets only owner_admin record a payment', () => {
    for (const role of EMPLOYEE_ROLES) {
      const result = checkAuthorization({
        actor: employeeActor(role),
        tenant: employeeTenant,
        resource: 'payments',
        action: 'record_payment',
        siteId: OWN_SITE,
      });
      expect(result.allowed).toBe(role === 'owner_admin');
    }
  });

  it('lets only owner_admin issue a credit note', () => {
    for (const role of EMPLOYEE_ROLES) {
      const result = checkAuthorization({
        actor: employeeActor(role),
        tenant: employeeTenant,
        resource: 'credit_notes',
        action: 'create',
        siteId: OWN_SITE,
      });
      expect(result.allowed).toBe(role === 'owner_admin');
    }
  });

  it('keeps office_staff out of financial reads despite their broad access elsewhere', () => {
    const canManageSites = checkAuthorization({
      actor: employeeActor('office_staff'),
      tenant: employeeTenant,
      resource: 'sites',
      action: 'update',
      siteId: OWN_SITE,
    });
    expect(canManageSites.allowed).toBe(true);

    for (const resource of ['charges', 'payments', 'financial_dashboard'] as const) {
      const result = checkAuthorization({
        actor: employeeActor('office_staff'),
        tenant: employeeTenant,
        resource,
        action: 'read',
        siteId: OWN_SITE,
      });
      expect(result.allowed, `office_staff must not read ${resource}`).toBe(false);
    }

    // Expenses are open entry and closed financial view (2026-09-27, part D):
    // the office reads and records rows, never the totals.
    const expenseFinancials = checkAuthorization({
      actor: employeeActor('office_staff'),
      tenant: employeeTenant,
      resource: 'expenses',
      action: 'view_financials',
    });
    expect(expenseFinancials.allowed).toBe(false);
  });

  it('lets office_staff read and record expenses (owner instruction 2026-09-27, part D.4)', () => {
    for (const action of ['read', 'create'] as const) {
      const result = checkAuthorization({
        actor: employeeActor('office_staff'),
        tenant: employeeTenant,
        resource: 'expenses',
        action,
      });
      expect(result.allowed, `office_staff expenses.${action}`).toBe(true);
    }
    const imports = checkAuthorization({
      actor: employeeActor('office_staff'),
      tenant: employeeTenant,
      resource: 'expenses',
      action: 'import',
    });
    expect(imports.allowed).toBe(false);
  });

  it('lets office_staff record a manual overage approval but never the management review', () => {
    const manual = checkAuthorization({
      actor: employeeActor('office_staff'),
      tenant: employeeTenant,
      resource: 'time_overages',
      action: 'approve_manual',
      siteId: OWN_SITE,
    });
    expect(manual.allowed).toBe(true);

    const review = checkAuthorization({
      actor: employeeActor('office_staff'),
      tenant: employeeTenant,
      resource: 'time_overages',
      action: 'approve_management_review',
      siteId: OWN_SITE,
    });
    expect(review.allowed).toBe(false);
  });

  it('never lets a technician record a manual approval for their own overage', () => {
    const result = checkAuthorization({
      actor: employeeActor('technician'),
      tenant: employeeTenant,
      resource: 'time_overages',
      action: 'approve_manual',
      siteId: OWN_SITE,
      ownership: { isOwnRecord: true },
    });
    expect(result.allowed).toBe(false);
  });

  it('lets only the account owner approve spend on the customer side', () => {
    for (const role of CUSTOMER_USER_ROLES) {
      const result = checkAuthorization({
        actor: customerActor(role),
        tenant: customerTenant,
        resource: 'time_overages',
        action: 'approve_customer',
        siteId: OWN_SITE,
      });
      expect(result.allowed).toBe(role === 'primary_account_owner');
    }
  });
});
