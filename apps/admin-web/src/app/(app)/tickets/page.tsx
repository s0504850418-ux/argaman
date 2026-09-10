import { listSites, listTickets } from '@argaman/api-client';
import type { SiteSummary, TicketSummary } from '@argaman/api-client';
import { TICKET_STATUSES } from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';

import {
  DataTable,
  ErrorPanel,
  FilterTabs,
  PageHeader,
  RowLink,
  SelectField,
  StatusBadge,
  SubmitButton,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstant, formatTime, orDash } from '@/lib/format';
import { TICKET_PRIORITY_LABELS, TICKET_STATUS_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * Every ticket in the tenant, filtered the way the office thinks about them.
 *
 * A ticket carries `site_id` and no site name — the API deliberately keeps the
 * ticket payload to the ticket — so the sites are read once and joined here.
 * One extra request for the whole page beats a name-less list or a request per
 * row, and the site list is small enough that this stays honest.
 */

const PAGE_SIZE = 50;

function isTicketStatus(value: string | undefined): value is TicketStatus {
  return value !== undefined && (TICKET_STATUSES as readonly string[]).includes(value);
}

/** A link back to this screen with the filters that are actually set. */
function ticketsHref(params: {
  status?: TicketStatus | undefined;
  siteId?: string | undefined;
  cursor?: string | undefined;
}): string {
  const query = new URLSearchParams();
  if (params.status !== undefined) query.set('status', params.status);
  if (params.siteId !== undefined && params.siteId !== '') query.set('site_id', params.siteId);
  if (params.cursor !== undefined) query.set('cursor', params.cursor);
  const text = query.toString();
  return text === '' ? '/tickets' : `/tickets?${text}`;
}

export default async function TicketsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; site_id?: string; cursor?: string }>;
}) {
  const params = await searchParams;
  const status = isTicketStatus(params.status) ? params.status : undefined;
  const siteId = params.site_id === '' ? undefined : params.site_id;
  const client = serverApiClient();

  let tickets: TicketSummary[];
  let nextCursor: string | null;
  let sites: SiteSummary[];

  try {
    const [ticketPage, sitePage] = await Promise.all([
      listTickets(client, {
        status,
        site_id: siteId,
        cursor: params.cursor ?? null,
        limit: PAGE_SIZE,
      }),
      listSites(client, { limit: 200 }),
    ]);
    tickets = ticketPage.items;
    nextCursor = ticketPage.meta.next_cursor ?? null;
    sites = sitePage.items;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const siteNames = new Map(sites.map((site) => [site.id, site.name]));

  const columns: readonly Column<TicketSummary>[] = [
    {
      header: 'כותרת',
      cell: (ticket) => <RowLink href={`/tickets/${ticket.id}`} label={ticket.title} />,
    },
    { header: 'אתר', cell: (ticket) => orDash(siteNames.get(ticket.site_id)) },
    {
      header: 'סטטוס',
      cell: (ticket) => (
        <StatusBadge status={ticket.status} label={TICKET_STATUS_LABELS[ticket.status]} />
      ),
    },
    {
      header: 'דחיפות',
      cell: (ticket) => (
        <StatusBadge status={ticket.priority} label={TICKET_PRIORITY_LABELS[ticket.priority]} />
      ),
    },
    {
      header: 'הביקור',
      cell: (ticket) =>
        ticket.visit_scheduled_date === null
          ? 'לא שויכה'
          : `${formatDate(ticket.visit_scheduled_date)} ${formatTime(ticket.visit_scheduled_start_time)}`,
    },
    { header: 'נפתחה', cell: (ticket) => formatInstant(ticket.created_at) },
  ];

  const tabs: FilterOption[] = [
    { href: ticketsHref({ siteId }), label: 'הכול', active: status === undefined },
    ...TICKET_STATUSES.map((value) => ({
      href: ticketsHref({ status: value, siteId }),
      label: TICKET_STATUS_LABELS[value],
      active: status === value,
    })),
  ];

  return (
    <>
      <PageHeader title="קריאות" description="כל הקריאות במערכת, מהחדשה לישנה." />

      <FilterTabs options={tabs} />

      {/*
        A plain GET form: the filter is in the address bar, so a filtered list
        can be sent to a colleague and reopened tomorrow. The status travels as
        a hidden field so choosing a site does not silently drop the tab.
      */}
      <form className="mb-4 flex flex-wrap items-end gap-3">
        {status !== undefined && <input type="hidden" name="status" value={status} />}
        <div className="min-w-64">
          <SelectField
            name="site_id"
            label="אתר"
            defaultValue={siteId ?? ''}
            options={[
              { value: '', label: 'כל האתרים' },
              ...sites.map((site) => ({
                value: site.id,
                label: `${site.customer_name} · ${site.name}`,
              })),
            ]}
          />
        </div>
        <SubmitButton label="סינון" />
      </form>

      <DataTable
        columns={columns}
        rows={tickets}
        rowKey={(ticket) => ticket.id}
        empty="אין קריאות שעונות על הסינון הזה."
      />

      {/*
        Paging is one-way. The cursor is a position in this exact ordering, so
        the only truthful links are "older" and "back to the newest"; it
        disappears by itself, because the API returns one only when the page
        came back full.
      */}
      {(nextCursor !== null || params.cursor !== undefined) && (
        <FilterTabs
          options={[
            ...(params.cursor !== undefined
              ? [{ href: ticketsHref({ status, siteId }), label: 'חזרה לחדשות', active: false }]
              : []),
            ...(nextCursor !== null
              ? [
                  {
                    href: ticketsHref({ status, siteId, cursor: nextCursor }),
                    label: 'לקריאות ישנות יותר',
                    active: false,
                  },
                ]
              : []),
          ]}
        />
      )}
    </>
  );
}
