import { listSites, listTickets } from '@argaman/api-client';
import type { SiteSummary, TicketSummary } from '@argaman/api-client';
import { TICKET_MACHINE, businessDate, isTerminal } from '@argaman/business-rules';
import { foldedLineLabel, groupTicketsForPortal } from '@argaman/client-core';
import { TICKET_STATUSES } from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';

import { FilterPanel, GroupHeading } from '@/components/entity-ui';
import {
  DataTable,
  ErrorPanel,
  FilterTabs,
  LinkButton,
  PageHeader,
  RowLink,
  SelectField,
  StatusBadge,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstant, formatTime } from '@/lib/format';
import { TICKET_STATUS_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * Every ticket this customer user may see, newest first.
 *
 * Round 2c principle 6: the row of seven status tabs became the one quick
 * pair — "פתוחות" (whatever is not finished) against "הכול" — with the exact
 * status still reachable through the one "סינון" panel. "פתוחות" is decided
 * by the shared ticket state machine, so this list and the office's agree on
 * what is still open.
 */

const BASE = '/portal/tickets';

function isTicketStatus(value: string | undefined): value is TicketStatus {
  return value !== undefined && (TICKET_STATUSES as readonly string[]).includes(value);
}

export default async function PortalTicketsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; view?: string }>;
}) {
  const params = await searchParams;
  const status = isTicketStatus(params.status) ? params.status : undefined;
  const showAll = params.view === 'all' || status !== undefined;

  let tickets: TicketSummary[];
  let sites: SiteSummary[] = [];
  try {
    const client = serverApiClient();
    const [page, sitePage] = await Promise.all([
      listTickets(client, { status, limit: 50 }),
      listSites(client, { limit: 200 }).catch(() => null),
    ]);
    tickets = page.items;
    sites = sitePage?.items ?? [];
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  // "פתוחות": every ticket the state machine has not finished with. Filtered
  // from the fetched page rather than asked of the API, which takes exactly
  // one status at a time.
  const rows = showAll
    ? tickets
    : tickets.filter((ticket) => !isTerminal(TICKET_MACHINE, ticket.status));

  const siteNames = new Map(sites.map((site) => [site.id, site.name]));
  const multiSite = sites.length > 1;
  const sections = groupTicketsForPortal(rows, siteNames, businessDate(new Date()));

  const columns: readonly Column<TicketSummary>[] = [
    {
      header: 'נושא',
      cell: (ticket) => <RowLink href={`/portal/tickets/${ticket.id}`} label={ticket.title} />,
    },
    {
      header: 'סטטוס',
      cell: (ticket) => (
        <StatusBadge status={ticket.status} label={TICKET_STATUS_LABELS[ticket.status]} />
      ),
    },
    {
      header: 'הביקור',
      cell: (ticket) =>
        ticket.visit_scheduled_date === null
          ? 'טרם שויכה'
          : `${formatDate(ticket.visit_scheduled_date)} ${formatTime(ticket.visit_scheduled_start_time)}`,
    },
    { header: 'נפתחה', cell: (ticket) => formatInstant(ticket.created_at) },
  ];

  // The one quick pair the round allows: open against everything.
  const tabs: FilterOption[] = [
    { href: BASE, label: 'פתוחות', active: !showAll },
    { href: `${BASE}?view=all`, label: 'הכול', active: showAll && status === undefined },
  ];

  return (
    <>
      <PageHeader
        title="התקלות שלי"
        description="כל התקלות בסניפים שלכם, מהחדשה לישנה."
        actions={<LinkButton href="/portal/tickets/new" label="פתיחת תקלה חדשה" />}
      />

      <FilterTabs options={tabs} />

      <div className="mb-4">
        <FilterPanel action={BASE} activeCount={status === undefined ? 0 : 1} clearHref={BASE}>
          <SelectField
            name="status"
            label="סטטוס"
            defaultValue={status ?? ''}
            options={[
              { value: '', label: 'כל הסטטוסים' },
              ...TICKET_STATUSES.map((value) => ({
                value,
                label: TICKET_STATUS_LABELS[value],
              })),
            ]}
          />
        </FilterPanel>
      </div>

      {/* Findings 10-11 (fix run 2026-10-01): split by branch for a
          multi-branch customer, and defects of the same upcoming visit fold
          into one "ביקור קרוב" item. Opening it shows each defect on its
          own — every one stays its own record, closed on its own. */}
      {sections.length === 0 ? (
        <p className="text-sm text-muted">{showAll ? 'אין תקלות להצגה.' : 'אין תקלות פתוחות.'}</p>
      ) : (
        sections.map((section) => (
          <div key={section.siteId} className="mb-5">
            {multiSite && <GroupHeading title={section.siteName} level="site" />}
            {section.upcoming.map((group) => (
              <details key={group.visitId} className="mb-2 rounded-md border border-line bg-white">
                <summary className="flex min-h-[48px] cursor-pointer list-none flex-col justify-center gap-0.5 px-3.5 py-2 hover:bg-base [&::-webkit-details-marker]:hidden">
                  <span className="font-heading text-sm font-bold text-ink">
                    {`ביקור קרוב · ${formatDate(group.date)}${
                      group.startTime === null ? '' : ` ${formatTime(group.startTime)}`
                    }`}
                  </span>
                  <span className="text-xs text-muted">
                    {group.lines.map(foldedLineLabel).join(' · ')}
                  </span>
                </summary>
                <ul className="space-y-1 border-t border-line p-2">
                  {group.tickets.map((ticket) => (
                    <li
                      key={ticket.id}
                      className="flex items-center justify-between gap-3 rounded-md px-2 py-1.5 hover:bg-base"
                    >
                      <span className="min-w-0">
                        <RowLink href={`/portal/tickets/${ticket.id}`} label={ticket.title} />
                        <span className="block text-xs text-placeholder">
                          {`נפתחה ${formatInstant(ticket.created_at)}`}
                        </span>
                      </span>
                      <StatusBadge
                        status={ticket.status}
                        label={TICKET_STATUS_LABELS[ticket.status]}
                      />
                    </li>
                  ))}
                </ul>
              </details>
            ))}
            {section.rest.length > 0 && (
              <DataTable
                columns={columns}
                rows={section.rest}
                rowKey={(ticket) => ticket.id}
                empty=""
              />
            )}
          </div>
        ))
      )}
    </>
  );
}
