import type { VersionStatus } from '@argaman/shared-types';

/**
 * How a dated version — a plan, a site's contract terms — is named on a
 * screen, on the web and on the phone alike (release-gates round,
 * 2026-09-27).
 *
 * The status itself is never worked out here. The server decides it with the
 * one rule (`valid_from <= D < valid_to` on today's business date in
 * Asia/Jerusalem, `versions.ts` in business-rules) and sends it on every
 * version; the screens used to read "`valid_to` is null" as "in force", which
 * called the next plan the current one for the thirty days of every change's
 * notice. This file only puts the server's answer into words, one wording for
 * every surface.
 */

/** `2026-10-01` as `01.10.2026`. A business date is split, never parsed. */
export function dottedDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return match === null ? date : `${match[3]!}.${match[2]!}.${match[1]!}`;
}

/** "בתוקף כעת" / "עתידית — מתחילה ב-01.10.2026" / "הסתיימה". */
export function versionStatusLabel(version: { status: VersionStatus; valid_from: string }): string {
  switch (version.status) {
    case 'in_effect':
      return 'בתוקף כעת';
    case 'upcoming':
      return `עתידית — מתחילה ב-${dottedDate(version.valid_from)}`;
    case 'ended':
      return 'הסתיימה';
  }
}

/** The end of a version as a cell shows it: the date it ends, or that it has none. */
export function versionEndLabel(version: { valid_to: string | null }): string {
  return version.valid_to === null ? 'ללא תאריך סיום' : dottedDate(version.valid_to);
}

/** The period a version covers, for a single cell: `01.03.2026 – 01.10.2026` or `מ-01.10.2026`. */
export function versionPeriodLabel(version: {
  valid_from: string;
  valid_to: string | null;
}): string {
  return version.valid_to === null
    ? `מ-${dottedDate(version.valid_from)}`
    : `${dottedDate(version.valid_from)} – ${dottedDate(version.valid_to)}`;
}

/**
 * The line under the version in force that announces the next one:
 * "מסלול חדש ייכנס לתוקף ב-01.10.2026", for contract terms
 * "תנאי חוזה חדשים ייכנסו לתוקף ב-01.10.2026", or for payment terms
 * "תנאי תשלום חדשים ייכנסו לתוקף ב-01.10.2026".
 */
export function upcomingVersionLine(
  upcoming: { valid_from: string },
  kind: 'plan' | 'terms' | 'payment_terms',
): string {
  const date = dottedDate(upcoming.valid_from);
  switch (kind) {
    case 'plan':
      return `מסלול חדש ייכנס לתוקף ב-${date}`;
    case 'terms':
      return `תנאי חוזה חדשים ייכנסו לתוקף ב-${date}`;
    case 'payment_terms':
      return `תנאי תשלום חדשים ייכנסו לתוקף ב-${date}`;
  }
}
