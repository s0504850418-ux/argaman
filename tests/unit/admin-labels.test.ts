import { describe, expect, it } from 'vitest';

import { AUDIT_ACTIONS } from '@argaman/server-core';
import {
  API_ERROR_CODES,
  BUSINESS_EVENT_TYPES,
  CUSTOMER_STATUSES,
  CUSTOMER_USER_STATUSES,
  EMPLOYEE_STATUSES,
  EXPENSE_SOURCES,
  SITE_STATUSES,
} from '@argaman/shared-types';

import {
  AUDIT_ACTION_LABELS,
  AUDIT_ENTITY_LABELS,
  ERROR_LABELS,
  EVENT_TYPE_LABELS,
  EXPENSE_SOURCE_LABELS,
  STATUS_LABELS,
} from '../../apps/admin-web/src/lib/labels.ts';

/**
 * Every value the Admin interface can be handed has Hebrew words for it.
 *
 * The closed maps — ticket status, visit status, charge type and the rest —
 * are `Record<Enum, string>`, so TypeScript already refuses an untranslated
 * value. These four are keyed by plain strings because the underlying column
 * is free text, which means nothing but a test stops a screen from showing
 * `overage_approval_needed` to a person in an otherwise Hebrew sentence.
 */

/** A label is missing if it is absent, empty, or still the raw value. */
function missing(labels: Readonly<Record<string, string>>, values: readonly string[]): string[] {
  return values.filter((value) => {
    const label = labels[value];
    return label === undefined || label.trim() === '' || label === value;
  });
}

describe('labels for values stored as free text', () => {
  it('names every business event a notification can be raised for', () => {
    expect(missing(EVENT_TYPE_LABELS, BUSINESS_EVENT_TYPES)).toEqual([]);
  });

  it('names every action the audit log writes', () => {
    // The audit screen is read when something has gone wrong, which is the
    // worst moment to be shown an untranslated identifier.
    expect(missing(AUDIT_ACTION_LABELS, Object.values(AUDIT_ACTIONS))).toEqual([]);
  });

  it('names every status the shared status map is used for', () => {
    const shared = [
      ...CUSTOMER_STATUSES,
      ...SITE_STATUSES,
      ...EMPLOYEE_STATUSES,
      ...CUSTOMER_USER_STATUSES,
    ];
    expect(missing(STATUS_LABELS, shared)).toEqual([]);
  });

  it('names both ways an expense can arrive', () => {
    expect(missing(EXPENSE_SOURCE_LABELS, EXPENSE_SOURCES)).toEqual([]);
  });
});

describe('refusals', () => {
  it('words every error code a form can come back with', () => {
    /*
     * Not every code in the API belongs on a screen — a few are raised before
     * a request reaches a handler, and the client turns those into its own.
     * What must not happen is a code the office meets in normal work having no
     * wording, so the ones a form can actually produce are listed explicitly.
     */
    const reachableFromAForm = [
      API_ERROR_CODES.VALIDATION_FAILED,
      API_ERROR_CODES.ROLE_NOT_PERMITTED,
      API_ERROR_CODES.FORBIDDEN,
      API_ERROR_CODES.NOT_FOUND,
      API_ERROR_CODES.CONFLICT,
      API_ERROR_CODES.VERSION_CONFLICT,
      API_ERROR_CODES.INVALID_STATUS_TRANSITION,
      API_ERROR_CODES.CROSS_TENANT_ACCESS_DENIED,
      API_ERROR_CODES.QUOTE_REQUIRES_MANAGEMENT_APPROVAL,
      API_ERROR_CODES.OVERAGE_MANAGEMENT_REVIEW_REQUIRED,
      API_ERROR_CODES.MANUAL_APPROVAL_REQUIRES_OFFICE_STAFF,
      API_ERROR_CODES.PARTIAL_PAYMENT_NOT_SUPPORTED,
      API_ERROR_CODES.CHARGE_ALREADY_PAID,
      API_ERROR_CODES.PAYMENT_RECORDING_OWNER_ADMIN_ONLY,
      API_ERROR_CODES.PLAN_DOWNGRADE_NOT_PERMITTED,
      API_ERROR_CODES.PLAN_NOTICE_PERIOD_NOT_MET,
      API_ERROR_CODES.CANCELLATION_WINDOW_CLOSED,
      API_ERROR_CODES.TICKET_PHOTO_REQUIRED,
      API_ERROR_CODES.INCOMPLETE_REASON_REQUIRED,
      API_ERROR_CODES.IMPORT_VALIDATION_FAILED,
      API_ERROR_CODES.IMPORT_BATCH_NOT_CONFIRMABLE,
      API_ERROR_CODES.SOS_ALREADY_CLAIMED,
    ];

    expect(missing(ERROR_LABELS, reachableFromAForm)).toEqual([]);
  });

  it('reads as a rule rather than an apology', () => {
    // The point of wording a business refusal at all: it should say which rule
    // was met, not that something went wrong.
    expect(ERROR_LABELS['QUOTE_REQUIRES_MANAGEMENT_APPROVAL']).toContain('אישור הנהלה');
    expect(ERROR_LABELS['PARTIAL_PAYMENT_NOT_SUPPORTED']).toContain('תשלום חלקי');
  });
});

describe('the audit log names every kind of record it holds', () => {
  it('has a Hebrew label for every entityType the server writes', async () => {
    const { readdir, readFile } = await import('node:fs/promises');
    const path = await import('node:path');
    const root = path.resolve(import.meta.dirname, '../../packages/server-core/src');
    const written = new Set<string>();
    const walk = async (dir: string): Promise<void> => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(full);
        else if (entry.name.endsWith('.ts')) {
          for (const match of (await readFile(full, 'utf8')).matchAll(/entityType: '([a-z_]+)'/g)) {
            written.add(match[1]!);
          }
        }
      }
    };
    await walk(root);

    expect(written.size).toBeGreaterThan(10);
    expect([...written].filter((type) => AUDIT_ENTITY_LABELS[type] === undefined)).toEqual([]);
  });
});
