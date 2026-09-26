import { listNotifications, listOverages, listTickets, listVisits } from '@argaman/api-client';
import type { TicketSummary, VisitSummary } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate } from '@argaman/business-rules';
import { isAccountOwner } from '@argaman/client-core';

import {
  CardGrid,
  DataTable,
  ErrorPanel,
  LinkButton,
  Note,
  PageHeader,
  RowLink,
  Section,
  Stat,
  StatusBadge,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatDateLong, formatInstant, formatTime } from '@/lib/format';
import { TICKET_STATUS_LABELS, VISIT_STATUS_LABELS } from '@/lib/labels';
import { currentCustomer } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * The customer's home: what is coming, what is open, what is waiting.
 *
 * Every read is scoped server-side to the sites this customer user may reach,
 * so nothing here filters by site: asking for "my tickets" and receiving only
 * mine is a property of the API, not of this page.
 *
 * The counts are read together and fail independently. A site employee has no
 * approval queue at all, and an account owner whose approvals request fails
 * should still see their visits — one refused read must not blank the page.
 */
export default async function PortalHomePage() {
  const customer = await currentCustomer();
  if (customer === null) return null;

  const mayApprove = isAccountOwner(customer);
  const client = serverApiClient();
  const today = businessDate(new Date());
  const horizon = addDaysToIsoDate(today, 30);

  let visits: VisitSummary[];
  let tickets: TicketSummary[];
  let unread: number;
  let waiting: number;

  try {
    const [visitPage, ticketPage, inbox, approvals] = await Promise.all([
      listVisits(client, { from: today, to: horizon, status: 'scheduled', limit: 5 }),
      listTickets(client, { limit: 5 }),
      listNotifications(client, { limit: 1 }).catch(() => null),
      mayApprove
        ? listOverages(client, { status: 'pending_customer_approval', limit: 50 }).catch(() => null)
        : Promise.resolve(null),
    ]);
    visits = visitPage.items;
    tickets = ticketPage.items;
    unread = inbox?.unread_count ?? 0;
    waiting = approvals?.items.length ?? 0;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const visitColumns: readonly Column<VisitSummary>[] = [
    { header: 'סניף', cell: (visit) => visit.site_name },
    { header: 'מועד', cell: (visit) => formatDateLong(visit.scheduled_date) },
    { header: 'שעה', cell: (visit) => formatTime(visit.scheduled_start_time) },
    {
      header: 'סטטוס',
      cell: (visit) => (
        <StatusBadge status={visit.status} label={VISIT_STATUS_LABELS[visit.status]} />
      ),
    },
  ];

  const ticketColumns: readonly Column<TicketSummary>[] = [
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
    { header: 'נפתחה', cell: (ticket) => formatInstant(ticket.created_at) },
  ];

  return (
    <>
      <PageHeader
        title={`שלום ${customer.full_name}`}
        {...(customer.customer_name === null ? {} : { description: customer.customer_name })}
        actions={
          <>
            <LinkButton href="/portal/tickets/new" label="פתיחת קריאה חדשה" />
            <LinkButton href="/portal/sos/new" label="קריאת חירום" tone="danger" />
          </>
        }
      />

      <CardGrid>
        <Stat label="הודעות שלא נקראו" value={String(unread)} href="/portal/notifications" />
        {mayApprove && (
          <Stat
            label="בקשות לתוספת זמן שממתינות לכם"
            value={String(waiting)}
            href="/portal/approvals"
          />
        )}
      </CardGrid>

      <Section
        title="הביקורים הקרובים"
        actions={<RowLink href="/portal/visits" label="כל הביקורים" />}
      >
        <DataTable
          columns={visitColumns}
          rows={visits}
          rowKey={(visit) => visit.id}
          empty="אין ביקורים מתוכננים בחודש הקרוב."
        />
      </Section>

      <Section
        title="הקריאות האחרונות"
        actions={<RowLink href="/portal/tickets" label="כל הקריאות" />}
      >
        <DataTable
          columns={ticketColumns}
          rows={tickets}
          rowKey={(ticket) => ticket.id}
          empty="עדיין לא נפתחו קריאות."
        />
      </Section>

      {!mayApprove && (
        <Section>
          <Note>חיובים, מסלול ואישור תוספות זמן פתוחים לבעל החשבון הראשי בארגון שלכם.</Note>
        </Section>
      )}
    </>
  );
}
