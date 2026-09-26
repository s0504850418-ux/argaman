/**
 * What makes two service areas the same area.
 *
 * Owner instruction, part E (2026-09-27): "ירושלים", "י-ם" and "ירושלים "
 * must not become three areas. The server settles the spelling on every write
 * (server-core `service-areas.ts`) and the forms preselect the listed area a
 * record already has (client-core `service-areas.ts`); both ask these two
 * questions, so they are answered once, here.
 */

/** Trimmed, inner whitespace collapsed to one space. Empty is null. */
export function normaliseServiceArea(value: string | null | undefined): string | null {
  if (value == null) return null;
  const tidy = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  return tidy === '' ? null : tidy;
}

/** Two spellings are one area when they agree ignoring case and spacing. */
export function serviceAreaKey(value: string): string {
  return value.normalize('NFC').replace(/\s+/g, '').toLowerCase();
}
