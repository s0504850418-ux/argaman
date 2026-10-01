import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { foldedLineLabel, groupTicketsForPortal } from '@argaman/client-core';

/**
 * The portal's grouped defects (fix run 2026-10-01, findings 10 and 11):
 * one "ביקור קרוב" item per upcoming visit, the same wording folded with
 * its count, branches never merged, emergencies never entering — and all
 * of it display only: every defect stays its own record.
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf8');

const TODAY = '2026-10-01';

const ticket = (overrides: Record<string, unknown>) => ({
  id: String(Math.random()),
  site_id: 'a',
  visit_id: 'v-a',
  title: 'ידית שבורה',
  status: 'assigned_to_visit',
  visit_scheduled_date: '2026-10-05',
  visit_scheduled_start_time: '08:00',
  ...overrides,
});

const NAMES = new Map([
  ['a', 'סניף ראשי'],
  ['b', 'סניף צפון'],
]);

describe('groupTicketsForPortal', () => {
  it('two broken handles at branch A and an oven at branch B: two separate upcoming visits, "ידית שבורה ×2" at A', () => {
    const sections = groupTicketsForPortal(
      [
        ticket({ id: '1' }),
        ticket({ id: '2' }),
        ticket({
          id: '3',
          site_id: 'b',
          visit_id: 'v-b',
          title: 'תקלה בתנור',
          visit_scheduled_date: '2026-10-07',
        }),
      ],
      NAMES,
      TODAY,
    );

    expect(sections.map((section) => section.siteName)).toEqual(['סניף ראשי', 'סניף צפון']);
    // Branches are never merged into one visit.
    expect(sections[0]?.upcoming).toHaveLength(1);
    expect(sections[1]?.upcoming).toHaveLength(1);
    expect(sections[0]?.upcoming[0]?.visitId).not.toBe(sections[1]?.upcoming[0]?.visitId);

    const lines = sections[0]?.upcoming[0]?.lines ?? [];
    expect(lines.map(foldedLineLabel)).toEqual(['ידית שבורה ×2']);
    // Each defect stays its own record inside the opened view.
    expect(sections[0]?.upcoming[0]?.tickets).toHaveLength(2);
  });

  it('keeps separate defects as separate lines inside the one visit', () => {
    const sections = groupTicketsForPortal(
      [ticket({ id: '1' }), ticket({ id: '2', title: 'תקלה בתנור' })],
      NAMES,
      TODAY,
    );
    expect(sections[0]?.upcoming[0]?.lines.map(foldedLineLabel)).toEqual([
      'ידית שבורה',
      'תקלה בתנור',
    ]);
  });

  it('leaves the past, the closed and the unassigned out of the folded item', () => {
    const sections = groupTicketsForPortal(
      [
        ticket({ id: 'past', visit_scheduled_date: '2026-09-20' }),
        ticket({ id: 'done', status: 'done' }),
        ticket({ id: 'loose', visit_id: null, visit_scheduled_date: null, status: 'open' }),
        ticket({ id: 'up' }),
      ],
      NAMES,
      TODAY,
    );
    const section = sections[0];
    expect(section?.upcoming[0]?.tickets.map((entry) => entry.id)).toEqual(['up']);
    expect(section?.rest.map((entry) => entry.id)).toEqual(['past', 'done', 'loose']);
  });

  it('puts the branch that needs the eye first: nearest upcoming visit, then open defects', () => {
    const sections = groupTicketsForPortal(
      [
        ticket({ id: 'b1', site_id: 'b', visit_id: 'v-b', visit_scheduled_date: '2026-10-03' }),
        ticket({ id: 'a1', visit_scheduled_date: '2026-10-09' }),
      ],
      NAMES,
      TODAY,
    );
    expect(sections.map((section) => section.siteName)).toEqual(['סניף צפון', 'סניף ראשי']);
  });
});

describe('the screens read the one helper', () => {
  const SCREENS = [
    'apps/admin-web/src/app/portal/tickets/page.tsx',
    'apps/admin-web/src/app/portal/page.tsx',
    'apps/mobile-app/app/portal/tickets/index.tsx',
    'apps/mobile-app/app/portal/index.tsx',
  ];
  it.each(SCREENS)('%s groups through groupTicketsForPortal', (rel) => {
    const source = read(rel);
    expect(source).toContain('groupTicketsForPortal');
    expect(source).toContain('foldedLineLabel');
  });

  it('the navigation button left the portal (finding 12), and stayed with the field', () => {
    for (const rel of [
      'apps/admin-web/src/app/portal/page.tsx',
      'apps/mobile-app/app/portal/index.tsx',
    ]) {
      expect(read(rel)).not.toContain('"ניווט"');
      expect(read(rel)).not.toContain("'ניווט'");
      expect(read(rel)).not.toContain('>ניווט<');
    }
    expect(read('apps/mobile-app/app/field/index.tsx')).toContain('label="ניווט"');
  });
});
