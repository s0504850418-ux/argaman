import type { LeadSummary } from '@argaman/api-client';
import {
  addDaysToIsoDate,
  businessDate,
  businessLocalToInstant,
  whatsAppDigits,
} from '@argaman/business-rules';
import { formatInstant } from '@argaman/mobile-core';
import type { IsoDate, LeadSource, LeadStage } from '@argaman/shared-types';

import { FOLLOW_UP_BUCKET_LABELS } from './crm-labels';

/**
 * The web's CRM arithmetic, on the phone.
 *
 * Copied from `apps/admin-web/src/lib/crm.ts` rather than imported, because
 * the phone does not depend on the web application; each function names the
 * one it came from. Everything time-related runs in the business timezone
 * through `@argaman/business-rules`, exactly as on the web, so "tomorrow at
 * nine" set from a phone whose clock is on another zone still means nine in
 * Jerusalem — a follow-up that lands an hour out is a customer nobody rang.
 */

/** A `tel:` link, or null when there is no number to ring. (`telephoneHref`) */
export function telephoneHref(phone: string | null): string | null {
  if (phone === null) return null;
  const digits = phone.replace(/[^\d+]/g, '');
  return digits.length < 7 ? null : `tel:${digits}`;
}

/**
 * A WhatsApp link, or null. (`whatsAppHref`)
 *
 * The number is normalised by the shared rule rather than here, so this
 * screen and anything else that ever links to a conversation agree about what
 * `052-555-1234` means.
 */
export function whatsAppHref(phone: string | null): string | null {
  const digits = whatsAppDigits(phone);
  return digits === null ? null : `https://wa.me/${digits}`;
}

/** A `mailto:` link, or null. (`emailHref`) */
export function emailHref(email: string | null): string | null {
  return email === null || email.trim() === '' ? null : `mailto:${email.trim()}`;
}

/**
 * The three dates a follow-up is almost always set for. (`followUpPresets`)
 *
 * One tap each, which is the whole point: a follow-up that costs a date
 * picker is a follow-up somebody skips when the telephone rings again. The
 * hours are the office's own rhythm — later today means the end of the
 * afternoon, any other day means the start of the morning.
 */
export interface FollowUpPreset {
  key: 'today' | 'tomorrow' | 'next_week';
  label: string;
  at: string;
}

export function followUpPresets(now: Date): FollowUpPreset[] {
  const today = businessDate(now);

  return [
    {
      key: 'today',
      label: 'היום אחר הצהריים',
      at: businessLocalToInstant(today, 16).toISOString(),
    },
    {
      key: 'tomorrow',
      label: 'מחר בבוקר',
      at: businessLocalToInstant(addDaysToIsoDate(today, 1), 9).toISOString(),
    },
    {
      key: 'next_week',
      label: 'בעוד שבוע',
      at: businessLocalToInstant(addDaysToIsoDate(today, 7), 9).toISOString(),
    },
  ];
}

/**
 * A `datetime-local` value as an instant in the business timezone.
 * (`localInputToInstant`)
 *
 * The value is `2026-09-20T09:00` with no zone at all, so reading it with
 * `new Date()` would attach the device's zone to it. Returns null for
 * anything that is not that exact shape, so a malformed value is a field left
 * alone rather than a date in 1970.
 */
export function localInputToInstant(value: string | null): string | null {
  if (value === null) return null;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (match === null) return null;
  return businessLocalToInstant(
    match[1] as IsoDate,
    Number(match[2]),
    Number(match[3]),
  ).toISOString();
}

/**
 * The "other time" on the phone.
 *
 * React Native has no `datetime-local` input, so the screen picks a day from
 * the calendar and an hour from the clock (owner instruction, round 2a item
 * 5, 2026-09-29) and joins them as `YYYY-MM-DD HH:MM`, which is read by the
 * web's rule above once the space becomes the `T` that rule expects. Null for
 * anything else — a day with no hour, or an hour with no day — so a
 * half-chosen value is refused rather than sent, and never sent as
 * `at: null`, which is how the API is told a follow-up was completed (the
 * web's `followUpInstantFrom` refuses for the same reason).
 */
export function typedFollowUpInstant(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  return localInputToInstant(trimmed.replace(' ', 'T'));
}

/**
 * The filters the leads list understands, as a phone route. (`leadsHref`)
 *
 * Lives here rather than in a screen so that every link to the list is built
 * one way. The rule that made this worth extracting is the one below: "no
 * owner" is a work queue, and a work queue that includes closed leads is a
 * count nobody can reconcile with the rows behind it.
 */
export interface LeadFilters {
  stage?: LeadStage | undefined;
  source?: LeadSource | undefined;
  followUp?: 'today' | 'overdue' | 'scheduled' | undefined;
  unassigned?: boolean;
  openOnly?: boolean;
  q?: string | undefined;
}

export function leadsRoute(filters: LeadFilters): string {
  const pairs: [string, string][] = [];

  if (filters.stage !== undefined) pairs.push(['stage', filters.stage]);
  if (filters.source !== undefined) pairs.push(['source', filters.source]);
  if (filters.followUp !== undefined) pairs.push(['follow_up', filters.followUp]);

  /*
   * "No owner" always means "no owner and still open".
   *
   * The CRM dashboard counts unassigned leads with `stage not in ('won',
   * 'lost')`, because a lead that was lost while nobody had picked it up is
   * not work anybody is meant to do. A link from that number to a list without
   * the same restriction gives a count of three above a list of fifteen, and
   * neither number can be checked against the other.
   */
  if (filters.unassigned === true) {
    pairs.push(['unassigned', '1']);
    pairs.push(['open_only', '1']);
  } else if (filters.openOnly === true) {
    pairs.push(['open_only', '1']);
  }

  if (filters.q !== undefined && filters.q !== '') pairs.push(['q', filters.q]);

  // Joined by hand: React Native's runtime implements URLSearchParams only in part.
  const query = pairs.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
  return query === '' ? '/staff/crm/leads' : `/staff/crm/leads?${query}`;
}

/** The follow-up badge as the web's list and detail write it: the bucket, then the moment. */
export function followUpLabel(
  lead: Pick<LeadSummary, 'next_follow_up_at' | 'follow_up_bucket'>,
): string {
  if (lead.next_follow_up_at === null) return FOLLOW_UP_BUCKET_LABELS.none;
  return `${FOLLOW_UP_BUCKET_LABELS[lead.follow_up_bucket]} · ${formatInstant(lead.next_follow_up_at)}`;
}
