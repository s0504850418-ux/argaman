import { describe, expect, it } from 'vitest';

import type { CurrentActor } from '@argaman/api-client';
import type { CustomerUserRole, EmployeeRole } from '@argaman/shared-types';

import { offlineEnabledFor, surfaceFor, surfacePath } from './roles.ts';
import type { MobileSurface } from './roles.ts';

/**
 * One application, six roles, three surfaces.
 *
 * The table is typed against the role unions, so adding a role to the schema
 * without deciding where it lands is a compile error here rather than a blank
 * screen on somebody's phone.
 */
const STAFF_SURFACES: Readonly<Record<EmployeeRole, MobileSurface>> = {
  owner_admin: 'staff',
  office_staff: 'staff',
  // A senior technician is a field role: they work visits and take
  // escalations, so they get the day view and the offline layer.
  senior_technician: 'field',
  technician: 'field',
};

const CUSTOMER_SURFACES: Readonly<Record<CustomerUserRole, MobileSurface>> = {
  primary_account_owner: 'portal',
  site_employee: 'portal',
};

function employee(role: EmployeeRole): CurrentActor {
  return {
    actor_type: 'employee',
    id: `employee-${role}`,
    full_name: 'עובד',
    all_sites: role !== 'technician',
    site_ids: [],
    role,
    customer_id: null,
    customer_name: null,
  };
}

function customer(role: CustomerUserRole): CurrentActor {
  return {
    actor_type: 'customer_user',
    id: `customer-${role}`,
    full_name: 'לקוח',
    all_sites: false,
    site_ids: ['site-1'],
    role,
    customer_id: 'customer-1',
    customer_name: 'מסעדה',
  };
}

describe('which surface a role lands on', () => {
  it('sends every staff role where the table says', () => {
    for (const [role, surface] of Object.entries(STAFF_SURFACES)) {
      expect(surfaceFor(employee(role as EmployeeRole))).toBe(surface);
    }
  });

  it('sends both customer roles to the portal', () => {
    for (const [role, surface] of Object.entries(CUSTOMER_SURFACES)) {
      expect(surfaceFor(customer(role as CustomerUserRole))).toBe(surface);
    }
  });

  it('maps a surface to the route it lives under', () => {
    expect(surfacePath('field')).toBe('/field');
    expect(surfacePath('portal')).toBe('/portal');
    expect(surfacePath('staff')).toBe('/staff');
  });
});

describe('who may initialise the offline layer', () => {
  it('is the two field roles and nobody else', () => {
    expect(offlineEnabledFor(employee('technician'))).toBe(true);
    expect(offlineEnabledFor(employee('senior_technician'))).toBe(true);

    expect(offlineEnabledFor(employee('owner_admin'))).toBe(false);
    expect(offlineEnabledFor(employee('office_staff'))).toBe(false);
    expect(offlineEnabledFor(customer('primary_account_owner'))).toBe(false);
    expect(offlineEnabledFor(customer('site_employee'))).toBe(false);
  });

  it('is nobody while the identity is still unresolved', () => {
    // Before GET /me has answered there is no role, and "no role" must not
    // open an encrypted store on the off chance.
    expect(offlineEnabledFor(null)).toBe(false);
  });
});
