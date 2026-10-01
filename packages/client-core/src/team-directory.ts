/**
 * The telephone book, grouped (fix run 2026-10-01, finding 2): category
 * rows — name, how many people, a chevron — opening to the people with
 * dial and WhatsApp. "המשרד" stays pinned above the categories and the
 * search runs across all of them. Grouping is client-side off the `role`
 * the directory read already carries: no new endpoint, no permission moved,
 * and the offline copy keeps answering exactly as before.
 */

export interface DirectoryPerson {
  name: string;
  role: string;
  phone?: string | null;
}

export interface TeamDirectoryGroup<T extends DirectoryPerson> {
  role: string;
  name: string;
  entries: T[];
}

/** The owner's category names, in his order. */
export const TEAM_DIRECTORY_GROUPS: readonly { role: string; name: string }[] = [
  { role: 'owner_admin', name: 'הנהלה' },
  { role: 'senior_technician', name: 'טכנאים בכירים' },
  { role: 'office_staff', name: 'משרד' },
  { role: 'technician', name: 'טכנאים' },
];

/**
 * The directory under its category rows, empty categories dropped. A role a
 * future feature invents still shows its people — under the raw role —
 * rather than losing them from the phone book.
 */
export function groupTeamDirectory<T extends DirectoryPerson>(
  entries: readonly T[],
): TeamDirectoryGroup<T>[] {
  const known = TEAM_DIRECTORY_GROUPS.map((group) => ({
    role: group.role,
    name: group.name,
    entries: entries.filter((entry) => entry.role === group.role),
  }));
  const knownRoles = new Set(TEAM_DIRECTORY_GROUPS.map((group) => group.role));
  const strange = [...new Set(entries.map((e) => e.role).filter((role) => !knownRoles.has(role)))];
  return [
    ...known,
    ...strange.map((role) => ({
      role,
      name: role,
      entries: entries.filter((entry) => entry.role === role),
    })),
  ].filter((group) => group.entries.length > 0);
}

/** The search, across every category: by name or by telephone digits. */
export function filterTeamDirectory<T extends DirectoryPerson>(
  entries: readonly T[],
  q: string,
): T[] {
  const needle = q.trim();
  if (needle === '') return [...entries];
  const digits = needle.replace(/[^\d]/g, '');
  return entries.filter(
    (entry) =>
      entry.name.includes(needle) ||
      (digits !== '' && (entry.phone ?? '').replace(/[^\d]/g, '').includes(digits)),
  );
}
