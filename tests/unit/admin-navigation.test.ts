import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { CurrentActor } from '@argaman/api-client';
import { EMPLOYEE_ROLES, employeePermissionScope } from '@argaman/shared-types';
import type { EmployeeRole } from '@argaman/shared-types';

import {
  NAV_GROUPS,
  landingPathFor,
  navigationFor,
} from '../../apps/admin-web/src/lib/navigation.ts';

/**
 * The staff navigation against the permission matrix.
 *
 * QA finding D5: the overage queue was offered to a senior technician, whom
 * the matrix gives no access to `time_overages` at all — not read, not create,
 * not either approval. The link could only ever lead to a refusal. The fix
 * changes the link, not the matrix.
 */

const hrefsFor = (role: EmployeeRole) =>
  navigationFor(role).flatMap((group) => group.items.map((item) => item.href));

describe('the overage approvals link', () => {
  it('is not offered to a senior technician, whom the matrix gives no read on time_overages', () => {
    expect(employeePermissionScope('senior_technician', 'time_overages', 'read')).toBe('none');
    expect(hrefsFor('senior_technician')).not.toContain('/approvals');
  });

  it('is still offered to the office and to management', () => {
    expect(hrefsFor('office_staff')).toContain('/approvals');
    expect(hrefsFor('owner_admin')).toContain('/approvals');
  });

  it('is not offered to a technician either', () => {
    expect(hrefsFor('technician')).not.toContain('/approvals');
  });
});

describe('every link that names its matrix resource', () => {
  const declared = NAV_GROUPS.flatMap((group) => group.items).filter(
    (item) => item.resource !== undefined,
  );

  it('exists, so this check is not vacuous', () => {
    expect(declared.map((item) => item.href)).toContain('/approvals');
  });

  it('is never offered to a role the matrix gives no read on that resource', () => {
    // A subset, not an equality: a technician may read their own overages and
    // is still not sent to the office's queue of everybody's. What may never
    // happen is a link to a resource the role cannot read at all.
    for (const item of declared) {
      const blind = item.roles.filter(
        (role) => employeePermissionScope(role, item.resource!, 'read') === 'none',
      );
      expect(blind, item.href).toEqual([]);
    }
  });
});

describe('the navigation a role is given', () => {
  it('drops a group with nothing in it, and gives an unidentified caller nothing', () => {
    expect(navigationFor(undefined)).toEqual([]);
    for (const role of EMPLOYEE_ROLES) {
      for (const group of navigationFor(role)) expect(group.items.length).toBeGreaterThan(0);
    }
  });
});

/**
 * The first screen after signing in.
 *
 * The root page used to send every employee to `/dashboard`, and the
 * dashboard is not in a technician's navigation: they landed on a screen made
 * of six refusals. The rule now comes from the navigation itself, so a role
 * lands on the first screen it is offered, and both the root page and the
 * dashboard use the one helper.
 */

// The helper reads the actor type and, for staff, the role; the fixtures carry
// exactly that.
const employee = (role: EmployeeRole): CurrentActor =>
  ({ actor_type: 'employee', role }) as CurrentActor;

const customer = { actor_type: 'customer_user' } as CurrentActor;

describe('the landing screen', () => {
  it('sends a technician to the page that says the work is in the app, and offers nothing else', () => {
    // DECISIONS.md §19 and the owner's decision of 2026-09-23: a technician
    // works from the app; the web gives them one page that says so (F-04).
    expect(landingPathFor(employee('technician'))).toBe('/in-the-app');
    expect(hrefsFor('technician')).toEqual(['/in-the-app']);
  });

  it('offers the global search box only to the roles the matrix lets search (F-03)', () => {
    expect(employeePermissionScope('technician', 'global_search', 'read')).toBe('none');
    for (const role of ['owner_admin', 'office_staff', 'senior_technician'] as const) {
      expect(employeePermissionScope(role, 'global_search', 'read'), role).not.toBe('none');
    }
  });

  it('sends the office, management and a senior technician to the dashboard', () => {
    for (const role of ['owner_admin', 'office_staff', 'senior_technician'] as const) {
      expect(landingPathFor(employee(role)), role).toBe('/dashboard');
    }
  });

  it('sends a customer to the portal, and an unresolved caller to the staff default', () => {
    expect(landingPathFor(customer)).toBe('/portal');
    expect(landingPathFor(null)).toBe('/dashboard');
  });

  it('never sends an employee to a screen their navigation does not offer', () => {
    for (const role of EMPLOYEE_ROLES) {
      expect(hrefsFor(role), role).toContain(landingPathFor(employee(role)));
    }
  });

  it('is the one rule both the root page and the dashboard apply', () => {
    const app = fileURLToPath(new URL('../../apps/admin-web/src/app/', import.meta.url));
    const root = readFileSync(`${app}page.tsx`, 'utf8');
    const dashboard = readFileSync(`${app}(app)/dashboard/page.tsx`, 'utf8');
    expect(root).toContain('redirect(landingPathFor(actor))');
    expect(root).not.toContain("'/dashboard'");
    // Before any data read: the redirect comes ahead of the Promise.all.
    expect(dashboard.indexOf('landingPathFor(actor)')).toBeGreaterThan(0);
    expect(dashboard.indexOf('landingPathFor(actor)')).toBeLessThan(
      dashboard.indexOf('Promise.all'),
    );
  });
});
