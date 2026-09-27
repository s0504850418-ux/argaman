import { describe, expect, it } from 'vitest';

import { CUSTOMER_USER_ROLES, EMPLOYEE_ROLES } from './enums.ts';
import {
  CUSTOMER_PERMISSION_MATRIX,
  EMPLOYEE_PERMISSION_MATRIX,
  customerPermissionScope,
  employeePermissionScope,
} from './permissions.ts';

/**
 * These tests guard the transcription itself. The large generated suite in
 * tests/permissions proves the running system obeys this table; this file
 * proves the table is well-formed and still says what PERMISSION_MATRIX.md
 * says on the rules that carry the most risk if they silently drift.
 */
describe('permission matrix data', () => {
  it('has no duplicate resource/action rows on the employee side', () => {
    const seen = new Set<string>();
    for (const entry of EMPLOYEE_PERMISSION_MATRIX) {
      const key = `${entry.resource}:${entry.action}`;
      expect(seen.has(key), `duplicate employee matrix row ${key}`).toBe(false);
      seen.add(key);
    }
  });

  it('has no duplicate resource/action rows on the customer side', () => {
    const seen = new Set<string>();
    for (const entry of CUSTOMER_PERMISSION_MATRIX) {
      const key = `${entry.resource}:${entry.action}`;
      expect(seen.has(key), `duplicate customer matrix row ${key}`).toBe(false);
      seen.add(key);
    }
  });

  it('gives every employee role an explicit scope on every row', () => {
    for (const entry of EMPLOYEE_PERMISSION_MATRIX) {
      for (const role of EMPLOYEE_ROLES) {
        expect(
          entry.scopes[role],
          `missing scope for ${role} on ${entry.resource}:${entry.action}`,
        ).toBeDefined();
      }
    }
  });

  it('gives every customer role an explicit scope on every row', () => {
    for (const entry of CUSTOMER_PERMISSION_MATRIX) {
      for (const role of CUSTOMER_USER_ROLES) {
        expect(
          entry.scopes[role],
          `missing scope for ${role} on ${entry.resource}:${entry.action}`,
        ).toBeDefined();
      }
    }
  });

  it('denies by default for any resource/action pair with no row', () => {
    expect(employeePermissionScope('owner_admin', 'sites', 'import')).toBe('none');
    expect(customerPermissionScope('primary_account_owner', 'sites', 'delete')).toBe('none');
  });

  it('lets nobody update or delete the audit log', () => {
    for (const role of EMPLOYEE_ROLES) {
      expect(employeePermissionScope(role, 'audit_log', 'update')).toBe('none');
      expect(employeePermissionScope(role, 'audit_log', 'delete')).toBe('none');
    }
  });

  it('restricts every financial capability to owner_admin', () => {
    const financial = [
      ['charges', 'read'],
      ['charges', 'view_financials'],
      ['payments', 'record_payment'],
      // Not `expenses` (R) or (C): since 2026-09-27 the office records and
      // reads expenses (below). The financial view of them stays management's.
      ['expenses', 'view_financials'],
      ['expenses', 'import'],
      ['credit_notes', 'create'],
      ['financial_dashboard', 'read'],
    ] as const;

    for (const [resource, action] of financial) {
      expect(employeePermissionScope('owner_admin', resource, action)).toBe('all');
      for (const role of EMPLOYEE_ROLES.filter((candidate) => candidate !== 'owner_admin')) {
        expect(
          employeePermissionScope(role, resource, action),
          `${role} must not have ${resource}:${action}`,
        ).toBe('none');
      }
    }
  });

  it('opens expense entry to the office and keeps the financial view closed (2026-09-27, part D.4)', () => {
    // Exactly the approved change: read and create gain office_staff; view_financials,
    // import and the financial dashboard do not.
    for (const action of ['read', 'create'] as const) {
      expect(employeePermissionScope('owner_admin', 'expenses', action)).toBe('all');
      expect(employeePermissionScope('office_staff', 'expenses', action)).toBe('all');
      expect(employeePermissionScope('senior_technician', 'expenses', action)).toBe('none');
      expect(employeePermissionScope('technician', 'expenses', action)).toBe('none');
    }
    for (const [resource, action] of [
      ['expenses', 'view_financials'],
      ['expenses', 'import'],
      ['financial_dashboard', 'read'],
      ['financial_dashboard', 'view_financials'],
    ] as const) {
      expect(employeePermissionScope('office_staff', resource, action)).toBe('none');
    }
    for (const role of CUSTOMER_USER_ROLES) {
      expect(customerPermissionScope(role, 'expenses', 'read')).toBe('none');
      expect(customerPermissionScope(role, 'expenses', 'create')).toBe('none');
    }
  });

  it('never exposes internal notes to a customer role', () => {
    for (const role of CUSTOMER_USER_ROLES) {
      expect(customerPermissionScope(role, 'internal_notes', 'read')).toBe('none');
      expect(customerPermissionScope(role, 'internal_notes', 'create')).toBe('none');
    }
  });

  it('lets only a technician escalate an SOS request', () => {
    expect(employeePermissionScope('technician', 'sos_requests', 'escalate')).toBe('own');
    expect(employeePermissionScope('senior_technician', 'sos_requests', 'escalate')).toBe('none');
    expect(employeePermissionScope('owner_admin', 'sos_requests', 'escalate')).toBe('none');
    expect(employeePermissionScope('office_staff', 'sos_requests', 'escalate')).toBe('none');
  });

  it('keeps management review of an overage with owner_admin alone', () => {
    expect(
      employeePermissionScope('owner_admin', 'time_overages', 'approve_management_review'),
    ).toBe('all');
    expect(
      employeePermissionScope('office_staff', 'time_overages', 'approve_management_review'),
    ).toBe('none');
  });

  it('lets office_staff record a manual overage approval but not a technician', () => {
    expect(employeePermissionScope('office_staff', 'time_overages', 'approve_manual')).toBe('all');
    expect(employeePermissionScope('technician', 'time_overages', 'approve_manual')).toBe('none');
  });

  it('lets only the primary account owner approve customer spend', () => {
    expect(
      customerPermissionScope('primary_account_owner', 'time_overages', 'approve_customer'),
    ).toBe('all');
    expect(customerPermissionScope('site_employee', 'time_overages', 'approve_customer')).toBe(
      'none',
    );
  });
});
