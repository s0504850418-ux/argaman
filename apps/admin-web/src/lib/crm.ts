import {
  addDaysToIsoDate,
  businessDate,
  businessLocalToInstant,
  whatsAppDigits,
} from '@argaman/business-rules';
import type { IsoDate } from '@argaman/shared-types';

/**
 * The CRM screens, and the small amount of arithmetic they need.
 *
 * Everything here runs on the server, in the business timezone, from the
 * server's clock. That matters more for CRM than anywhere else in the
 * interface: "tomorrow at nine" typed by somebody in the office must mean nine
 * in Jerusalem, not nine wherever the browser thinks it is, and a follow-up
 * that lands an hour out is a customer nobody rang.
 */

/** A `tel:` link, or null when there is no number to ring. */
export function telephoneHref(phone: string | null): string | null {
  if (phone === null) return null;
  const digits = phone.replace(/[^\d+]/g, '');
  return digits.length < 7 ? null : `tel:${digits}`;
}

/**
 * A WhatsApp link, or null.
 *
 * The number is normalised by the shared rule rather than here, so the office
 * screen and anything else that ever links to a conversation agree about what
 * `052-555-1234` means.
 */
export function whatsAppHref(phone: string | null): string | null {
  const digits = whatsAppDigits(phone);
  return digits === null ? null : `https://wa.me/${digits}`;
}

/** A `mailto:` link, or null. */
export function emailHref(email: string | null): string | null {
  return email === null || email.trim() === '' ? null : `mailto:${email.trim()}`;
}

/**
 * The three dates a follow-up is almost always set for.
 *
 * One click each, which is the whole point: a follow-up that costs a date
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
 *
 * The input hands back `2026-09-20T09:00` with no zone at all, so reading it
 * with `new Date()` would attach the server's zone to it — which in production
 * is UTC, three hours out from what the person typing meant.
 *
 * Returns null for anything that is not that exact shape, so a malformed value
 * is a field left alone rather than a date in 1970.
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

/** How urgently a follow-up bucket should read on screen. */
export function followUpTone(bucket: string): 'danger' | 'warning' | 'neutral' {
  if (bucket === 'overdue') return 'danger';
  if (bucket === 'today') return 'warning';
  return 'neutral';
}

export const FOLLOW_UP_BUCKET_LABELS: Readonly<Record<string, string>> = {
  none: 'אין מעקב',
  overdue: 'באיחור',
  today: 'להיום',
  scheduled: 'מתוכנן',
};

/**
 * The filters the leads list understands, as a URL.
 *
 * Lives here rather than in the page so that every link to the list is built
 * one way. The rule that made this worth extracting is the one below: "no
 * owner" is a work queue, and a work queue that includes closed leads is a
 * count nobody can reconcile with the rows behind it.
 */
export interface LeadFilters {
  stage?: string | undefined;
  source?: string | undefined;
  followUp?: 'today' | 'overdue' | 'scheduled' | undefined;
  unassigned?: boolean;
  openOnly?: boolean;
  q?: string | undefined;
  cursor?: string | undefined;
}

export function leadsHref(filters: LeadFilters): string {
  const query = new URLSearchParams();

  if (filters.stage !== undefined) query.set('stage', filters.stage);
  if (filters.source !== undefined) query.set('source', filters.source);
  if (filters.followUp !== undefined) query.set('follow_up', filters.followUp);

  /*
   * "No owner" always means "no owner and still open".
   *
   * The CRM dashboard counts unassigned leads with `stage not in ('won',
   * 'lost')`, because a lead that was lost while nobody had picked it up is
   * not work anybody is meant to do. A link from that number to a list without
   * the same restriction gives a count of three above a table of fifteen, and
   * neither number can be checked against the other.
   *
   * Applied here rather than at each call site so a new link cannot forget it.
   */
  if (filters.unassigned === true) {
    query.set('unassigned', '1');
    query.set('open_only', '1');
  } else if (filters.openOnly === true) {
    query.set('open_only', '1');
  }

  if (filters.q !== undefined && filters.q !== '') query.set('q', filters.q);
  if (filters.cursor !== undefined) query.set('cursor', filters.cursor);

  const text = query.toString();
  return text === '' ? '/crm/leads' : `/crm/leads?${text}`;
}

/**
 * The instant a "set a follow-up" submission actually asks for, or null.
 *
 * Two controls feed one action: the preset buttons, which post a ready instant,
 * and the typed field, which posts a local wall-clock value with no zone. This
 * decides between them in one place so the screen can refuse the third case.
 *
 * That third case is the reason this exists rather than being two lines inside
 * the action. `at: null` is how the API is told a follow-up was **completed**,
 * and an empty `datetime-local` submits happily as an empty string. Left to
 * fall through, pressing "set a follow-up" with an empty box would destroy the
 * follow-up that was already there and write "the follow-up was done" into the
 * timeline — with a success message on screen and nothing to show it had
 * happened. Completing has its own button beside it; this one refuses.
 */
export function followUpInstantFrom(
  preset: string | null,
  typedLocal: string | null,
): string | null {
  return preset ?? localInputToInstant(typedLocal);
}
