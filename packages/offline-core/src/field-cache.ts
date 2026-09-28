import {
  ApiClientError,
  getMaintenanceCatalog,
  getTicket,
  getVisit,
  listChecklistTemplates,
  listTicketAttachments,
  listVisitChecklists,
} from '@argaman/api-client';
import type {
  ApiClient,
  DayVisit,
  TechnicianDay,
  TicketAttachmentSummary,
  TicketSummary,
  VisitDetail,
} from '@argaman/api-client';
import type { TicketStatus, VisitStatus } from '@argaman/shared-types';

import type { LocalStore } from './store.ts';
import type { QueuedChange } from './types.ts';

/**
 * What a field screen shows with no signal (owner instruction, round 2a item
 * 0, 2026-09-29; OFFLINE_SYNC_SPEC.md §1: "view their already-loaded day …
 * ticket details, addresses, notes").
 *
 * The day screen always had its cached days. The screens behind it — a visit,
 * a ticket, a visit's checklists — read the server and nothing else, so in a
 * basement the technician opened a visit and got "לא ניתן להתחבר לשרת"
 * instead of the visit the phone had shown a minute before. Three pieces fix
 * that, and every field screen uses the same three:
 *
 *   * `readThrough` — the server when there is a signal, and every answer kept
 *     on the phone (`putRecord`); the kept answer when there is none; and, for
 *     a visit or a ticket never opened with a signal, the copy inside the
 *     cached day. Only when none of the three exists does a screen say so —
 *     in words about the phone, never a server error.
 *   * `prefetchWindowDetails` — after each sync with a signal, everything the
 *     rolling window's visits lead to is read and kept, so a technician who
 *     never opened a visit before losing the signal still finds it (§2).
 *   * `withQueuedVisit` / `withQueuedTicket` / `withQueuedDay` — what the
 *     phone did and has not sent yet, laid over what was kept: a visit
 *     started with no signal reads "in progress", a ticket closed reads
 *     "done", so the next step is offered at once. Only changes still on
 *     their way count; a refused one is not pretended into existence.
 */

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

export const recordKey = {
  visit: (visitId: string) => `visit:${visitId}`,
  ticket: (ticketId: string) => `ticket:${ticketId}`,
  checklists: (visitId: string) => `checklists:${visitId}`,
  checklistTemplates: () => 'checklist-templates',
  maintenanceCatalog: () => 'maintenance-catalog',
} as const;

/** A ticket as the ticket screen reads it: the record and its attachments. */
export interface FieldTicket {
  ticket: TicketSummary;
  attachments: TicketAttachmentSummary[];
  /**
   * Whether the server holds an "after" photo, when the attachments list is
   * not known — a ticket read out of a cached day carries only this flag.
   */
  afterPhotoOnServer: boolean;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** What a screen was given, and from where. */
export interface CachedRead<T> {
  data: T;
  /** `server`: just read. `cache`: kept from an earlier read. `day`: from a cached day. */
  source: 'server' | 'cache' | 'day';
  /** When the kept copy was read from the server; null for a fresh read. */
  fetchedAt: string | null;
}

/** A failure that means "no signal", not "the server said no". */
export function isNetworkFailure(error: unknown): boolean {
  return error instanceof ApiClientError && error.code === 'NETWORK_ERROR';
}

/**
 * Nothing on the phone to show. Said as such, in the phone's words: the
 * record was never read with a signal, and will be kept the next time.
 */
export class NotOnThisPhoneError extends Error {
  constructor() {
    super('הפרטים האלה עוד לא נשמרו בטלפון. הם יישמרו לבד בפעם הבאה שתהיה רשת.');
    this.name = 'NotOnThisPhoneError';
  }
}

export async function readThrough<T>(input: {
  store: LocalStore | null;
  key: string;
  /** What the connectivity listener says. False skips the server entirely. */
  online: boolean;
  fetch: () => Promise<T>;
  /** The copy inside a cached day, for a record never read with a signal. */
  fromDays?: () => Promise<T | null>;
  now: () => Date;
}): Promise<CachedRead<T>> {
  if (input.online) {
    try {
      const data = await input.fetch();
      if (input.store !== null) {
        await input.store
          .putRecord({ key: input.key, payload: data, fetchedAt: input.now().toISOString() })
          .catch(() => undefined);
      }
      return { data, source: 'server', fetchedAt: null };
    } catch (error: unknown) {
      // A refusal, a missing record, a validation failure: the server's word,
      // shown as it is. Only "no signal" falls through to the phone.
      if (!isNetworkFailure(error)) throw error;
    }
  }

  const kept = input.store === null ? null : await input.store.getRecord(input.key);
  if (kept !== null) return { data: kept.payload as T, source: 'cache', fetchedAt: kept.fetchedAt };

  const fromDay = input.fromDays === undefined ? null : await input.fromDays();
  if (fromDay !== null) return { data: fromDay, source: 'day', fetchedAt: null };

  throw new NotOnThisPhoneError();
}

// ---------------------------------------------------------------------------
// The copy inside a cached day
// ---------------------------------------------------------------------------

/** The server's own reading (repositories.ts, `all_tickets_terminal`). */
const TERMINAL = new Set<string>(['done', 'incomplete', 'cancelled'] satisfies TicketStatus[]);

function allTerminal(tickets: readonly { status: string }[]): boolean {
  return tickets.every((ticket) => TERMINAL.has(ticket.status));
}

async function findInDays(
  store: LocalStore,
  match: (visit: DayVisit) => boolean,
): Promise<DayVisit | null> {
  // The newest copy of a day first: a later pull describes the visit better.
  const days = await store.listDays();
  for (const day of days.sort((a, b) => (a.fetchedAt < b.fetchedAt ? 1 : -1))) {
    const payload = day.payload as TechnicianDay | null;
    const visit = payload?.visits?.find(match);
    if (visit !== undefined) return visit;
  }
  return null;
}

/** A visit as the visit screen reads it, built from the cached day that holds it. */
export async function visitFromDays(
  store: LocalStore | null,
  visitId: string,
): Promise<VisitDetail | null> {
  if (store === null) return null;
  const visit = await findInDays(store, (candidate) => candidate.id === visitId);
  if (visit === null) return null;
  return { ...visit, all_tickets_terminal: allTerminal(visit.tickets) };
}

/** A ticket as the ticket screen reads it, built from the cached day that holds it. */
export async function ticketFromDays(
  store: LocalStore | null,
  ticketId: string,
): Promise<FieldTicket | null> {
  if (store === null) return null;
  const visit = await findInDays(store, (candidate) =>
    candidate.tickets.some((ticket) => ticket.id === ticketId),
  );
  const ticket = visit?.tickets.find((candidate) => candidate.id === ticketId);
  if (visit === null || ticket === undefined) return null;
  return {
    ticket: {
      id: ticket.id,
      site_id: visit.site_id,
      visit_id: visit.id,
      title: ticket.title,
      description: ticket.description,
      status: ticket.status,
      priority: ticket.priority,
      version: ticket.version,
      incomplete_reason: null,
      visit_scheduled_date: visit.scheduled_date,
      visit_scheduled_start_time: visit.scheduled_start_time,
      created_at: '',
    },
    attachments: [],
    afterPhotoOnServer: ticket.has_after_photo,
  };
}

// ---------------------------------------------------------------------------
// What the phone did and has not sent yet
// ---------------------------------------------------------------------------

/**
 * The status the phone last queued for this entity and has not sent yet, or
 * null. Only changes still on their way — waiting or being sent — count: a
 * change the server refused or that conflicted is on the sync screen, not
 * pretended into the record.
 */
export function queuedStatusFor(
  changes: readonly QueuedChange[],
  entity: 'ticket' | 'visit',
  entityId: string,
): string | null {
  let latest: QueuedChange | null = null;
  for (const change of changes) {
    if (change.entity !== entity || change.entityId !== entityId) continue;
    if (change.status !== 'pending' && change.status !== 'syncing') continue;
    if (change.operation.kind !== 'ticket_status' && change.operation.kind !== 'visit_status') {
      continue;
    }
    if (latest === null || change.sequence > latest.sequence) latest = change;
  }
  if (latest === null) return null;
  return latest.operation.kind === 'ticket_status' || latest.operation.kind === 'visit_status'
    ? latest.operation.status
    : null;
}

function withQueuedTickets<T extends { id: string; status: TicketStatus }>(
  tickets: readonly T[],
  changes: readonly QueuedChange[],
): T[] {
  return tickets.map((ticket) => {
    const queued = queuedStatusFor(changes, 'ticket', ticket.id);
    return queued === null ? ticket : { ...ticket, status: queued as TicketStatus };
  });
}

export function withQueuedVisit(visit: VisitDetail, changes: readonly QueuedChange[]): VisitDetail {
  const queued = queuedStatusFor(changes, 'visit', visit.id);
  const tickets = withQueuedTickets(visit.tickets, changes);
  return {
    ...visit,
    ...(queued === null ? {} : { status: queued as VisitStatus }),
    tickets,
    all_tickets_terminal: allTerminal(tickets),
  };
}

export function withQueuedTicket(
  ticket: FieldTicket,
  changes: readonly QueuedChange[],
): FieldTicket {
  const queued = queuedStatusFor(changes, 'ticket', ticket.ticket.id);
  return queued === null
    ? ticket
    : { ...ticket, ticket: { ...ticket.ticket, status: queued as TicketStatus } };
}

export function withQueuedDay(day: TechnicianDay, changes: readonly QueuedChange[]): TechnicianDay {
  return {
    ...day,
    visits: day.visits.map((visit) => {
      const queued = queuedStatusFor(changes, 'visit', visit.id);
      return {
        ...visit,
        ...(queued === null ? {} : { status: queued as VisitStatus }),
        tickets: withQueuedTickets(visit.tickets, changes),
      };
    }),
  };
}

// ---------------------------------------------------------------------------
// Keeping it all before the signal goes (§2)
// ---------------------------------------------------------------------------

export interface PrefetchReport {
  visits: number;
  tickets: number;
  checklists: number;
  /** Reads refused or failed; the rest were kept. */
  failed: number;
  /** A network failure stopped it; what was read so far is kept. */
  interrupted: boolean;
}

/**
 * Reads and keeps everything the cached days lead to: each visit, its
 * checklists, each of its tickets with the attachments, and once the
 * checklist templates and the maintenance catalog (owner instruction, round 2a
 * item 0.ב: "not only the day's list").
 *
 * After the days are pulled, so it walks the window the phone now holds
 * (today and the next two days, §2). A record read in the last `freshForMs`
 * is not read again: a sync runs after every change the technician makes,
 * and re-reading a whole window each time would cost them their battery for
 * nothing. `force` reads everything — the first sync of a sign-in and a
 * return of the signal. A network failure stops the walk; a refusal skips
 * that one record.
 */
export async function prefetchWindowDetails(input: {
  store: LocalStore;
  api: ApiClient;
  now: () => Date;
  force?: boolean;
  freshForMs?: number;
}): Promise<PrefetchReport> {
  const report: PrefetchReport = {
    visits: 0,
    tickets: 0,
    checklists: 0,
    failed: 0,
    interrupted: false,
  };
  const freshFor = input.freshForMs ?? 10 * 60 * 1000;
  const nowMs = input.now().getTime();

  const stale = async (key: string): Promise<boolean> => {
    if (input.force === true) return true;
    const kept = await input.store.getRecord(key);
    return kept === null || nowMs - new Date(kept.fetchedAt).getTime() > freshFor;
  };
  const keep = async (key: string, read: () => Promise<unknown>): Promise<boolean> => {
    if (!(await stale(key))) return true;
    try {
      const payload = await read();
      await input.store.putRecord({ key, payload, fetchedAt: input.now().toISOString() });
      return true;
    } catch (error: unknown) {
      if (isNetworkFailure(error)) {
        report.interrupted = true;
        return false;
      }
      report.failed += 1;
      return true;
    }
  };

  const visits = new Map<string, DayVisit>();
  for (const day of await input.store.listDays()) {
    const payload = day.payload as TechnicianDay | null;
    for (const visit of payload?.visits ?? []) {
      if (visit.status !== 'cancelled') visits.set(visit.id, visit);
    }
  }

  const shared: [string, () => Promise<unknown>][] = [
    [recordKey.checklistTemplates(), () => listChecklistTemplates(input.api)],
    [recordKey.maintenanceCatalog(), () => getMaintenanceCatalog(input.api)],
  ];
  for (const [key, read] of shared) {
    if (!(await keep(key, read))) return report;
  }

  for (const visit of visits.values()) {
    if (!(await keep(recordKey.visit(visit.id), () => getVisit(input.api, visit.id)))) {
      return report;
    }
    report.visits += 1;
    if (
      !(await keep(recordKey.checklists(visit.id), () => listVisitChecklists(input.api, visit.id)))
    ) {
      return report;
    }
    report.checklists += 1;
    for (const ticket of visit.tickets) {
      const read = async (): Promise<FieldTicket> => {
        const [record, attachments] = await Promise.all([
          getTicket(input.api, ticket.id),
          listTicketAttachments(input.api, ticket.id),
        ]);
        return { ticket: record, attachments, afterPhotoOnServer: ticket.has_after_photo };
      };
      if (!(await keep(recordKey.ticket(ticket.id), read))) return report;
      report.tickets += 1;
    }
  }

  return report;
}
