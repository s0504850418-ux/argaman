/**
 * The portal's defect list, in the owner's shape (fix run 2026-10-01,
 * findings 10 and 11):
 *
 *  - Defects attached to the same UPCOMING visit fold into one "ביקור קרוב"
 *    item that says what is in it; the same wording folds with its count
 *    ("ידית שבורה ×2"), different defects are separate lines, and opening
 *    the item shows every defect on its own. Display only: each defect
 *    stays its own record, closed on its own.
 *  - A customer with several branches reads the list split by branch, each
 *    branch its own upcoming visit — branches are never merged into one
 *    visit — ordered by who needs the eye first: the nearest upcoming
 *    visit, then a branch with an open defect, then the rest by name.
 *  - Emergencies never enter: an SOS is not a ticket and lives on its own
 *    screens.
 */

export interface GroupableTicket {
  id: string;
  site_id: string;
  visit_id?: string | null;
  title: string;
  status: string;
  visit_scheduled_date?: string | null;
  visit_scheduled_start_time?: string | null;
}

export interface FoldedLine<T extends GroupableTicket> {
  title: string;
  count: number;
  tickets: T[];
}

export interface UpcomingVisitGroup<T extends GroupableTicket> {
  visitId: string;
  date: string;
  startTime: string | null;
  lines: FoldedLine<T>[];
  /** Every defect of the visit, in arrival order, for the opened view. */
  tickets: T[];
}

export interface SiteTicketSection<T extends GroupableTicket> {
  siteId: string;
  siteName: string;
  upcoming: UpcomingVisitGroup<T>[];
  /** Everything not riding an upcoming visit, in the list's own order. */
  rest: T[];
}

const OPEN_STATUSES = new Set(['open', 'assigned_to_visit', 'in_progress', 'incomplete']);

/** "ידית שבורה ×2", or the title alone when it is one. */
export function foldedLineLabel(line: { title: string; count: number }): string {
  return line.count === 1 ? line.title : `${line.title} ×${String(line.count)}`;
}

export function groupTicketsForPortal<T extends GroupableTicket>(
  tickets: readonly T[],
  siteNames: ReadonlyMap<string, string>,
  today: string,
): SiteTicketSection<T>[] {
  const order: string[] = [];
  const bySite = new Map<string, T[]>();
  for (const ticket of tickets) {
    let bucket = bySite.get(ticket.site_id);
    if (bucket === undefined) {
      bucket = [];
      bySite.set(ticket.site_id, bucket);
      order.push(ticket.site_id);
    }
    bucket.push(ticket);
  }

  const sections = order.map((siteId) => {
    const rows = bySite.get(siteId) ?? [];
    const visitOrder: string[] = [];
    const byVisit = new Map<string, T[]>();
    const rest: T[] = [];
    for (const ticket of rows) {
      const upcoming =
        ticket.visit_id != null &&
        ticket.visit_scheduled_date != null &&
        ticket.visit_scheduled_date >= today &&
        OPEN_STATUSES.has(ticket.status);
      if (!upcoming) {
        rest.push(ticket);
        continue;
      }
      const visitId = ticket.visit_id ?? '';
      let bucket = byVisit.get(visitId);
      if (bucket === undefined) {
        bucket = [];
        byVisit.set(visitId, bucket);
        visitOrder.push(visitId);
      }
      bucket.push(ticket);
    }

    const upcoming = visitOrder
      .map((visitId) => {
        const group = byVisit.get(visitId) ?? [];
        const lineOrder: string[] = [];
        const byTitle = new Map<string, T[]>();
        for (const ticket of group) {
          const title = ticket.title.trim();
          let bucket = byTitle.get(title);
          if (bucket === undefined) {
            bucket = [];
            byTitle.set(title, bucket);
            lineOrder.push(title);
          }
          bucket.push(ticket);
        }
        return {
          visitId,
          date: group[0]?.visit_scheduled_date ?? '',
          startTime: group[0]?.visit_scheduled_start_time ?? null,
          lines: lineOrder.map((title) => {
            const same = byTitle.get(title) ?? [];
            return { title, count: same.length, tickets: same };
          }),
          tickets: group,
        };
      })
      .sort((left, right) => left.date.localeCompare(right.date));

    return {
      siteId,
      siteName: siteNames.get(siteId) ?? '',
      upcoming,
      rest,
    };
  });

  // Who needs the eye first: the nearest upcoming visit, then a branch with
  // an open defect, then the rest, readably by name.
  const rank = (section: SiteTicketSection<T>): [string, number, string] => [
    section.upcoming[0]?.date ?? '9999-99-99',
    section.rest.some((ticket) => OPEN_STATUSES.has(ticket.status)) ? 0 : 1,
    section.siteName,
  ];
  return sections.sort((left, right) => {
    const a = rank(left);
    const b = rank(right);
    return a[0].localeCompare(b[0]) || a[1] - b[1] || a[2].localeCompare(b[2], 'he');
  });
}
