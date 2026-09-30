import { listTickets } from '@argaman/api-client';
import type { TicketSummary } from '@argaman/api-client';
import { TICKET_MACHINE, isTerminal } from '@argaman/business-rules';
import { TICKET_STATUSES } from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';

import { FilterPanel } from '@/components/entity-ui';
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
  try {
    const page = await listTickets(serverApiClient(), { status, limit: 50 });
    tickets = page.items;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  // "פתוחות": every ticket the state machine has not finished with. Filtered
  // from the fetched page rather than asked of the API, which takes exactly
  // one status at a time.
  const rows = showAll
    ? tickets
    : tickets.filter((ticket) => !isTerminal(TICKET_MACHINE, ticket.status));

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
        title="הקריאות שלי"
        description="כל הקריאות בסניפים שלכם, מהחדשה לישנה."
        actions={<LinkButton href="/portal/tickets/new" label="פתיחת קריאה חדשה" />}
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

      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(ticket) => ticket.id}
        empty={showAll ? 'אין קריאות להצגה.' : 'אין קריאות פתוחות.'}
      />
    </>
  );
}
