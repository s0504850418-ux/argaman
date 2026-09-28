import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import type { CurrentActor, SosSummary } from '@argaman/api-client';
import {
  SOS_LIVE_ONLY_MESSAGE,
  minutesToArrivalTarget,
  resolveConfirmation,
  sosFieldActions,
  sosFieldQueues,
} from '@argaman/client-core';
import type { EmployeeRole } from '@argaman/shared-types';

import { fieldMenu } from '../../apps/mobile-app/src/lib/navigation.ts';

/**
 * QA finding M3, the parts that are not a request: which calls a field role
 * is shown first, what the screens say, and that the phone never works an
 * emergency offline. Agreement with the server, action by action, is
 * tests/integration/sos-field-flow.test.ts.
 */

function staff(role: EmployeeRole, id: string): CurrentActor {
  return {
    actor_type: 'employee',
    id,
    full_name: role,
    role,
    all_sites: true,
    site_ids: [],
    customer_id: null,
    customer_name: null,
  };
}

function sos(overrides: Partial<SosSummary> = {}): SosSummary {
  return {
    id: 'sos-1',
    site_id: 'site-1',
    site_name: 'מאפייה',
    assigned_employee_id: 'tech',
    claimed_by_employee_id: null,
    escalated_to_employee_id: null,
    status: 'open',
    description: null,
    requested_at: '2026-09-15T08:00:00.000Z',
    arrival_target_at: '2026-09-15T11:00:00.000Z',
    claimed_at: null,
    en_route_at: null,
    technician_arrived_at: null,
    escalated_at: null,
    resolved_at: null,
    compensation_due: false,
    version: 1,
    ...overrides,
  };
}

const technician = staff('technician', 'tech');
const senior = staff('senior_technician', 'senior');

function source(path: string): string {
  return readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
}

describe('the field SOS list', () => {
  it('puts the calls a person is working first, then what they may take', () => {
    const queues = sosFieldQueues(
      [
        sos({ id: 'routed-to-me' }),
        sos({ id: 'mine', status: 'claimed', claimed_by_employee_id: 'tech' }),
        sos({ id: 'done', status: 'resolved', resolved_at: '2026-09-15T09:00:00.000Z' }),
      ],
      technician,
    );
    expect(queues.mine.map((item) => item.id)).toEqual(['mine']);
    expect(queues.toClaim.map((item) => item.id)).toEqual(['routed-to-me']);
    expect(queues.others).toEqual([]);
  });

  it('shows a senior the unassigned queue and the escalations waiting for them', () => {
    const queues = sosFieldQueues(
      [
        sos({ id: 'unassigned', assigned_employee_id: null }),
        sos({
          id: 'escalated',
          status: 'escalated',
          claimed_by_employee_id: 'tech',
          escalated_at: '2026-09-15T08:30:00.000Z',
        }),
      ],
      senior,
    );
    expect(queues.unassigned.map((item) => item.id)).toEqual(['unassigned']);
    expect(queues.toClaim.map((item) => item.id)).toEqual(['escalated']);
  });

  it('offers nothing to the office or management, whose SOS screens are elsewhere', () => {
    for (const role of ['owner_admin', 'office_staff'] as const) {
      const actions = sosFieldActions(sos(), staff(role, 'office'));
      expect(Object.values(actions).some((gate) => gate.offered)).toBe(false);
    }
  });
});

describe('what the SOS screens say', () => {
  it('warns before closing a call with no recorded arrival that it will not be billed', () => {
    expect(resolveConfirmation(sos())).toContain('אינה מחויבת');
    // Arrived but not signed out: not billed on its own, it goes to management
    // (DECISIONS.md section 39).
    const noDeparture = resolveConfirmation(
      sos({ technician_arrived_at: '2026-09-15T09:00:00.000Z', technician_departed_at: null }),
    );
    expect(noDeparture).toContain('לא נרשמה יציאה');
    expect(noDeparture).toContain('להחלטת הנהלה');
    expect(
      resolveConfirmation(
        sos({
          technician_arrived_at: '2026-09-15T09:00:00.000Z',
          technician_departed_at: '2026-09-15T10:00:00.000Z',
        }),
      ),
    ).not.toContain('אינה מחויבת');
  });

  it('counts down to the three-hour target, and past it', () => {
    expect(minutesToArrivalTarget(sos(), new Date('2026-09-15T10:30:00.000Z'))).toBe(30);
    expect(minutesToArrivalTarget(sos(), new Date('2026-09-15T11:10:00.000Z'))).toBe(-10);
  });

  it('explains the connection requirement in the words the screens use', () => {
    expect(SOS_LIVE_ONLY_MESSAGE).toContain('חיבור לרשת');
  });
});

describe('the phone never works an emergency offline', () => {
  const screens = [
    'apps/mobile-app/app/field/sos/index.tsx',
    'apps/mobile-app/app/field/sos/[id].tsx',
  ];

  it('never puts an SOS action in the offline queue or reads SOS from the cache', () => {
    for (const screen of screens) {
      const text = source(screen);
      expect(text, screen).not.toMatch(/queueChange|engine|store\.get/);
    }
  });

  it('disables every action without a connection and offers each one only through the gates', () => {
    const detail = source('apps/mobile-app/app/field/sos/[id].tsx');
    expect(detail).toContain('const disabled = busy || !online;');
    expect(detail).toMatch(/if \(!online\) \{\s*setError\(SOS_LIVE_ONLY_MESSAGE\);/);

    for (const action of ['claim', 'en_route', 'arrived', 'resolve', 'escalate']) {
      expect(detail, action).toContain(`{actions.${action}.offered ? (`);
    }
    expect(detail.match(/disabled=\{disabled\}/g)?.length).toBeGreaterThanOrEqual(6);
  });

  it('is reachable from the day screen and registered in the field stack', () => {
    // Since the design round (2026-09-28, item 11) the day screen carries its
    // own SOS button in the dark crown, and the menu lives in the drawer
    // (side-menu.tsx) with the emergencies in it, in the danger tone.
    expect(source('apps/mobile-app/app/field/index.tsx')).toContain("router.push('/field/sos')");
    expect(source('apps/mobile-app/src/components/side-menu.tsx')).toContain('fieldMenu()');
    expect(fieldMenu().flatMap((section) => section.items)).toContainEqual(
      expect.objectContaining({ href: '/field/sos', tone: 'danger' }),
    );
    const layout = source('apps/mobile-app/app/field/_layout.tsx');
    expect(layout).toContain('name="sos/index"');
    expect(layout).toContain('name="sos/[id]"');
  });
});
