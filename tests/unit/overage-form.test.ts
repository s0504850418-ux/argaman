import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { CurrentActor } from '@argaman/api-client';
import {
  OVERAGE_FORM_EXPLANATION,
  OVERAGE_NEEDS_CONNECTION,
  canRaiseOverage,
  describeRaisedOverage,
  overageNextStep,
} from '@argaman/client-core';
import { EMPLOYEE_ROLES, OVERAGE_STATUSES, OVERAGE_TOLERANCE_MINUTES } from '@argaman/shared-types';
import type { EmployeeRole } from '@argaman/shared-types';

import { ERROR_LABELS } from '../../apps/admin-web/src/lib/labels.ts';
import {
  OVERAGE_PROBLEM_CODES,
  overageSourceHref,
  raisedOverageHref,
} from '../../apps/admin-web/src/lib/overage-form.ts';

/**
 * QA finding H2, the parts that are not a request: who is offered the form,
 * what it says, and where the screens put it. The flow itself, from the form
 * to a charge, is tests/integration/overage-client-flow.test.ts.
 */

function employee(role: EmployeeRole): CurrentActor {
  return {
    actor_type: 'employee',
    id: 'e',
    full_name: 'x',
    role,
    all_sites: true,
    site_ids: [],
    customer_id: null,
    customer_name: null,
  };
}

function source(path: string): string {
  return readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
}

describe('who is offered the form', () => {
  it('follows the matrix: office and management always, a technician on own work, nobody else', () => {
    const offered = Object.fromEntries(
      EMPLOYEE_ROLES.map((role) => [
        role,
        {
          own: canRaiseOverage(employee(role), { isOwnWork: true }),
          notOwn: canRaiseOverage(employee(role), { isOwnWork: false }),
        },
      ]),
    );

    expect(offered).toEqual({
      owner_admin: { own: true, notOwn: true },
      office_staff: { own: true, notOwn: true },
      technician: { own: true, notOwn: false },
      senior_technician: { own: false, notOwn: false },
    });
  });
});

describe('what the form says', () => {
  it('explains before submit that nothing is billed without approval and review', () => {
    expect(OVERAGE_FORM_EXPLANATION).toContain(String(OVERAGE_TOLERANCE_MINUTES));
    expect(OVERAGE_FORM_EXPLANATION).toContain('סקירת הנהלה');
    expect(OVERAGE_NEEDS_CONNECTION).toContain('חיבור לרשת');
  });

  it('describes the outcome by what actually happened', () => {
    expect(describeRaisedOverage({ status: 'approved', tolerance_applied: true })).toContain(
      'אינה מחויבת',
    );
    expect(
      describeRaisedOverage({ status: 'pending_customer_approval', tolerance_applied: false }),
    ).toContain('לאישור');
  });

  it('names the next step for every status, and bills only after review', () => {
    for (const status of OVERAGE_STATUSES) {
      expect(overageNextStep({ status, tolerance_applied: false }).length).toBeGreaterThan(0);
    }
    expect(overageNextStep({ status: 'management_reviewed', tolerance_applied: false })).toContain(
      'תחויב',
    );
    expect(overageNextStep({ status: 'approved', tolerance_applied: false })).toContain(
      'לא תחויב לפני סקירת הנהלה',
    );
    expect(overageNextStep({ status: 'management_reviewed', tolerance_applied: true })).toContain(
      'לא תחויב',
    );
  });

  it('has words for every refusal the web form can redirect with', () => {
    for (const code of Object.values(OVERAGE_PROBLEM_CODES)) {
      expect(ERROR_LABELS[code], code).toBeDefined();
    }
  });
});

describe('where the screens put it', () => {
  it('returns each form to the screen of its own work, and opens the raised overage', () => {
    expect(overageSourceHref('ticket', 't')).toBe('/tickets/t');
    expect(overageSourceHref('visit', 'v')).toBe('/scheduling/v');
    expect(overageSourceHref('sos_request', 's')).toBe('/sos/s');
    expect(raisedOverageHref('o')).toBe('/approvals/o?raised=1');
  });

  it('gates every web form on canRaiseOverage', () => {
    for (const page of [
      'apps/admin-web/src/app/(app)/tickets/[id]/page.tsx',
      'apps/admin-web/src/app/(app)/scheduling/[visitId]/page.tsx',
      'apps/admin-web/src/app/(app)/sos/[id]/page.tsx',
    ]) {
      const text = source(page);
      expect(text, page).toMatch(/const mayRaiseOverage = canRaiseOverage\(actor/);
      expect(text, page).toMatch(/\{mayRaiseOverage && <RaiseOverageForm /);
      expect(text.match(/<RaiseOverageForm /g), page).toHaveLength(1);
    }
  });

  it('keeps the phone form live-only: gated on the role and the connection, never queued', () => {
    const component = source('apps/mobile-app/src/components/raise-overage.tsx');
    expect(component).toMatch(/if \(!canRaiseOverage\(actor, \{ isOwnWork \}\)\) return null;/);
    expect(component).toMatch(/!online \?/);
    expect(component).toContain('createOverage(api, read.body, { idempotencyKey: changeId })');
    expect(component).not.toMatch(/queueChange|engine/);

    for (const screen of [
      'apps/mobile-app/app/field/tickets/[id].tsx',
      'apps/mobile-app/app/field/visits/[id].tsx',
    ]) {
      expect(source(screen), screen).toMatch(/<RaiseOverage source=\{\{ kind: '(ticket|visit)'/);
    }
  });
});
