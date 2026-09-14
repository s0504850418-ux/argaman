import { describe, expect, it } from 'vitest';

import { EMPLOYEE_ROLES, employeePermissionScope } from '@argaman/shared-types';
import type { EmployeeRole } from '@argaman/shared-types';

import { NAV_GROUPS, navigationFor } from '../../apps/admin-web/src/lib/navigation.ts';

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
