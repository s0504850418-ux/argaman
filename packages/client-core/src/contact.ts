/**
 * Which contact a screen shows for a site (fix run 2026-10-01, finding 1,
 * owner decision): the branch's own contact person when there is one, and
 * otherwise the BUSINESS OWNER — the person deals are closed with — marked
 * as such, with dialling, for every role that sees the screen, the
 * technician included. One rule here so the day card, the visit screen and
 * the site cards cannot disagree.
 */

export interface ContactSource {
  contact_name?: string | null;
  contact_phone?: string | null;
  owner_contact_name?: string | null;
  owner_contact_phone?: string | null;
}

export interface ContactToShow {
  name: string | null;
  phone: string | null;
  /** True when the fallback is showing: label the person "בעל העסק". */
  isOwner: boolean;
}

/** The label beside an owner-fallback contact, everywhere. */
export const OWNER_CONTACT_LABEL = 'בעל העסק';

export function contactToShow(source: ContactSource | null | undefined): ContactToShow | null {
  if (source == null) return null;
  const name = source.contact_name ?? null;
  const phone = source.contact_phone ?? null;
  if (name !== null || phone !== null) return { name, phone, isOwner: false };
  const ownerName = source.owner_contact_name ?? null;
  const ownerPhone = source.owner_contact_phone ?? null;
  if (ownerName !== null || ownerPhone !== null) {
    return { name: ownerName, phone: ownerPhone, isOwner: true };
  }
  return null;
}
