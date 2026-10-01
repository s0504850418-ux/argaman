import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  TEAM_DIRECTORY_GROUPS,
  filterTeamDirectory,
  groupTeamDirectory,
} from '@argaman/client-core';

/**
 * The telephone book, grouped (fix run 2026-10-01, finding 2): category
 * rows in the owner's order, the office pinned above, one search across
 * all of them — and no endpoint or permission change: the grouping is a
 * client-side fold over the `role` the directory read always carried.
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf8');

const PEOPLE = [
  { name: 'אבי', role: 'technician', phone: '050-1111111' },
  { name: 'דנה', role: 'senior_technician', phone: '050-2222222' },
  { name: 'רות', role: 'owner_admin', phone: '050-3333333' },
  { name: 'יעל', role: 'office_staff', phone: null },
  { name: 'משה', role: 'technician', phone: '052-4444444' },
];

describe('groupTeamDirectory', () => {
  it("holds the owner's four categories, in his order, empty ones dropped", () => {
    expect(TEAM_DIRECTORY_GROUPS.map((group) => group.name)).toEqual([
      'הנהלה',
      'טכנאים בכירים',
      'משרד',
      'טכנאים',
    ]);
    const groups = groupTeamDirectory(PEOPLE);
    expect(groups.map((group) => [group.name, group.entries.length])).toEqual([
      ['הנהלה', 1],
      ['טכנאים בכירים', 1],
      ['משרד', 1],
      ['טכנאים', 2],
    ]);
    expect(groupTeamDirectory(PEOPLE.filter((p) => p.role === 'technician'))).toHaveLength(1);
  });

  it('never loses a person with a role it does not know', () => {
    const groups = groupTeamDirectory([...PEOPLE, { name: 'חדש', role: 'future_role' }]);
    expect(groups.at(-1)?.entries.map((entry) => entry.name)).toEqual(['חדש']);
  });
});

describe('filterTeamDirectory', () => {
  it('searches names across every category', () => {
    expect(filterTeamDirectory(PEOPLE, 'דנה').map((entry) => entry.name)).toEqual(['דנה']);
    // One query, two categories answered.
    const broad = filterTeamDirectory(
      [...PEOPLE, { name: 'דני המשרד', role: 'office_staff', phone: null }],
      'דנ',
    );
    expect(broad.map((entry) => entry.role).sort()).toEqual(['office_staff', 'senior_technician']);
  });

  it('searches telephone digits however they are punctuated', () => {
    expect(filterTeamDirectory(PEOPLE, '0504444').map((entry) => entry.name)).toEqual([]);
    expect(filterTeamDirectory(PEOPLE, '052-444').map((entry) => entry.name)).toEqual(['משה']);
    expect(filterTeamDirectory(PEOPLE, '')).toHaveLength(PEOPLE.length);
  });
});

describe('both surfaces fold the same list', () => {
  it('the phone groups and searches through the shared helpers, office row pinned', () => {
    const source = read('apps/mobile-app/src/components/team-directory.tsx');
    expect(source).toContain('groupTeamDirectory');
    expect(source).toContain('filterTeamDirectory');
    expect(source).toContain('<DirectoryRow entry={OFFICE_ROW} />');
    expect(source).toContain('SearchField');
  });

  it('the web groups and searches through the shared helpers, office row pinned', () => {
    const source = read('apps/admin-web/src/app/(app)/team/page.tsx');
    expect(source).toContain('groupTeamDirectory');
    expect(source).toContain('filterTeamDirectory');
    expect(source).toContain('<DirectoryRow entry={OFFICE_ROW} />');
    expect(source).toContain('SearchForm');
  });

  it('the endpoint did not move: the same projection, role included, no email and no pay', () => {
    const route = read('packages/server-core/src/routes/team-directory.ts');
    // The whole projection, verbatim: anything more would need its own case
    // for the office's eyes, and the grouping asked for nothing more.
    expect(route).toContain('select id, full_name as name, role::text as role, phone');
  });
});
