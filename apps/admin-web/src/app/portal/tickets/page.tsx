import { listTickets } from '@argaman/api-client';
import type { TicketSummary } from '@argaman/api-client';
import { TICKET_STATUSES } from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';

import {
  DataTable,
  ErrorPanel,
  FilterTabs,
  LinkButton,
  PageHeader,
  RowLink,
  StatusBadge,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstant, formatTime } from '@/lib/format';
import { TICKET_STATUS_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/** Every ticket this customer user may see, newest first, filterable by status. */

function isTicketStatus(value: string | undefined): value is TicketStatus {
  return value !== undefined && (TICKET_STATUSES as readonly string[]).includes(value);
}

function ticketsHref(status: TicketStatus | undefined): string {
  return status === undefined ? '/portal/tickets' : `/portal/tickets?status=${status}`;
}

export default async function PortalTicketsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const params = await searchParams;
  const status = isTicketStatus(params.status) ? params.status : undefined;

  let tickets: TicketSummary[];
  try {
    const page = await listTickets(serverApiClient(), { status, limit: 50 });
    tickets = page.items;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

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

  const tabs: FilterOption[] = [
    { href: ticketsHref(undefined), label: 'הכל', active: status === undefined },
    ...TICKET_STATUSES.map((value) => ({
      href: ticketsHref(value),
      label: TICKET_STATUS_LABELS[value],
      active: status === value,
    })),
  ];

  return (
    <>
      <PageHeader
        title="הקריאות שלי"
        description="כל הקריאות בסניפים שלכם, מהחדשה לישנה."
        actions={<LinkButton href="/portal/tickets/new" label="פתיחת קריאה חדשה" />}
      />

      <FilterTabs options={tabs} />

      <DataTable
        columns={columns}
        rows={tickets}
        rowKey={(ticket) => ticket.id}
        empty="אין קריאות להצגה."
      />
    </>
  );
}
