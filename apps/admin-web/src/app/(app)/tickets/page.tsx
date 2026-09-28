import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { createTicket, listSites, listTickets } from '@argaman/api-client';
import type { SiteSummary, TicketSummary } from '@argaman/api-client';
import { sosDescriptionFromTicket } from '@argaman/client-core';
import { TICKET_PRIORITIES, TICKET_STATUSES } from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';
import { createTicketSchema } from '@argaman/shared-validation';

import {
  CancelLink,
  DataTable,
  ErrorPanel,
  FilterTabs,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  LinkButton,
  PageHeader,
  ResponsiveList,
  RowLink,
  Section,
  SelectField,
  StackedList,
  StatusBadge,
  SubmitButton,
  TextAreaField,
  TextField,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { TicketWhenField, TicketWhenSubmit } from '@/components/ticket-when-field';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstant, formatTime, orDash } from '@/lib/format';
import { optionalTextField, runAction, textField, withDone, withError } from '@/lib/forms';
import { TICKET_PRIORITY_LABELS, TICKET_STATUS_LABELS } from '@/lib/labels';
import { newChangeId } from '@/lib/portal';
import { softRead } from '@/lib/soft-read';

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

/**
 * Opening a ticket on behalf of a customer.
 *
 * The matrix's own `tickets (C on behalf of customer)` row, held by the office
 * and management: a customer who telephones gets their ticket written down
 * here rather than being sent to the portal. The same schema the server
 * validates with, the same endpoint the portal posts to, and the same rendered
 * change id that makes a resubmission the same request rather than a second
 * ticket. The visit is not chosen: the server attaches the ticket to the
 * site's next scheduled visit, or leaves it open for the office to place.
 */
async function openTicket(formData: FormData) {
  'use server';

  const parsed = createTicketSchema.safeParse({
    site_id: textField(formData, 'site_id'),
    title: textField(formData, 'title'),
    description: optionalTextField(formData, 'description') ?? undefined,
    priority: textField(formData, 'priority'),
  });
  // A refusal reopens the form (`new=1`), so the reason is read beside it.
  if (!parsed.success) redirect(withError('/tickets?new=1', 'VALIDATION_FAILED'));

  // "היום — קריאת חירום" (round 2a item 2): no ticket. On to the emergency
  // call form, with the site and what was typed, where the fee and the
  // arrival commitment are shown before the call is sent.
  if (textField(formData, 'when') === 'emergency') {
    const query = new URLSearchParams({
      new: '1',
      site_id: parsed.data.site_id,
      description: sosDescriptionFromTicket(parsed.data.title, parsed.data.description ?? ''),
    });
    redirect(`/sos?${query.toString()}`);
  }

  const changeId = textField(formData, 'client_change_id');
  const failure = await runAction(async () => {
    await createTicket(serverApiClient(), {
      site_id: parsed.data.site_id,
      title: parsed.data.title,
      description: parsed.data.description,
      priority: parsed.data.priority,
      client_change_id: changeId === '' ? null : changeId,
    });
  });

  revalidatePath('/tickets');

  if (failure !== null) redirect(withError('/tickets?new=1', failure));
  // Back to the list, newest first, where the ticket now is.
  redirect(withDone('/tickets'));
}

export default async function TicketsPage({
  searchParams,
}: {
  searchParams: Promise<{
    status?: string;
    site_id?: string;
    cursor?: string;
    error?: string;
    done?: string;
    new?: string;
  }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const status = isTicketStatus(params.status) ? params.status : undefined;
  const siteId = params.site_id === '' ? undefined : params.site_id;
  const client = serverApiClient();

  /*
   * Three reads in one round trip, and each may fail on its own. The site
   * list is a join for the names and the filter; a role the matrix does not
   * let list sites still gets its tickets, with the site column blank, rather
   * than a refusal in place of the whole screen.
   */
  const [actor, ticketsRead, sitesRead] = await Promise.all([
    currentActor(),
    softRead(() =>
      listTickets(client, {
        status,
        site_id: siteId,
        cursor: params.cursor ?? null,
        limit: PAGE_SIZE,
      }),
    ),
    softRead(() => listSites(client, { limit: 200 })),
  ]);
  const mayOpen = hasRole(actor, ['owner_admin', 'office_staff']);

  // Both gone is the API being unreachable, and that deserves the reason
  // rather than two copies of it.
  if (ticketsRead.value === null && sitesRead.value === null) {
    return <ErrorPanel error={ticketsRead.error} />;
  }

  const tickets: TicketSummary[] = ticketsRead.value?.items ?? [];
  const nextCursor = ticketsRead.value?.meta.next_cursor ?? null;
  const sites: SiteSummary[] = sitesRead.value?.items ?? [];

  const siteNames = new Map(sites.map((site) => [site.id, site.name]));
  const siteOptions = sites.map((site) => ({
    value: site.id,
    label: `${site.customer_name} · ${site.name}`,
  }));

  // Named one by one, because the phone rendering shows a subset of them
  // under the row's link and must say the same thing the table says.
  const titleColumn: Column<TicketSummary> = {
    header: 'כותרת',
    cell: (ticket) => <RowLink href={`/tickets/${ticket.id}`} label={ticket.title} />,
  };
  const siteColumn: Column<TicketSummary> = {
    header: 'סניף',
    cell: (ticket) => orDash(siteNames.get(ticket.site_id)),
  };
  const statusColumn: Column<TicketSummary> = {
    header: 'סטטוס',
    cell: (ticket) => (
      <StatusBadge status={ticket.status} label={TICKET_STATUS_LABELS[ticket.status]} />
    ),
  };
  const priorityColumn: Column<TicketSummary> = {
    header: 'דחיפות',
    cell: (ticket) => (
      <StatusBadge status={ticket.priority} label={TICKET_PRIORITY_LABELS[ticket.priority]} />
    ),
  };
  const visitColumn: Column<TicketSummary> = {
    header: 'הביקור',
    cell: (ticket) =>
      ticket.visit_scheduled_date === null
        ? 'לא שויכה'
        : `${formatDate(ticket.visit_scheduled_date)} ${formatTime(ticket.visit_scheduled_start_time)}`,
  };
  const openedColumn: Column<TicketSummary> = {
    header: 'נפתחה',
    cell: (ticket) => formatInstant(ticket.created_at),
  };
  const columns: readonly Column<TicketSummary>[] = [
    titleColumn,
    siteColumn,
    statusColumn,
    priorityColumn,
    visitColumn,
    openedColumn,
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
      <PageHeader
        title="קריאות"
        description="כל הקריאות במערכת, מהחדשה לישנה."
        {...(mayOpen && !adding
          ? {
              actions: (
                // A list filtered to one site opens the form with that site chosen.
                <LinkButton
                  href={
                    siteId === undefined ? '/tickets?new=1' : `/tickets?site_id=${siteId}&new=1`
                  }
                  label="פתיחת קריאה"
                />
              ),
            }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'הקריאה נפתחה.' : undefined} />

      {/* Opened from the button at the top (owner instruction, part F). */}
      {mayOpen && adding && (
        <Section title="פתיחת קריאה על שם לקוח">
          {sitesRead.value === null ? (
            // The form cannot be filled in without a site to put on it, so the
            // reason the sites did not come stands where the form would be.
            <ErrorPanel error={sitesRead.error} />
          ) : (
            <FormCard
              title="קריאה חדשה"
              description="ללקוח שהתקשר. הקריאה תשויך לביקור הקרוב בסניף, או תישאר פתוחה עד שהמשרד ישבץ אותה."
              action={openTicket}
            >
              <HiddenField name="client_change_id" value={newChangeId()} />
              <div className="group space-y-3">
                <SelectField
                  name="site_id"
                  label="סניף"
                  required
                  defaultValue={siteId ?? ''}
                  options={[{ value: '', label: 'בחרו סניף' }, ...siteOptions]}
                />
                <TextField
                  name="title"
                  label="נושא הקריאה"
                  required
                  placeholder="לדוגמה: תקלה במקרר"
                />
                <TextAreaField name="description" label="תיאור (לא חובה)" rows={3} />
                <SelectField
                  name="priority"
                  label="דחיפות"
                  defaultValue="normal"
                  options={TICKET_PRIORITIES.filter((value) => value !== 'sos').map((value) => ({
                    value,
                    label: TICKET_PRIORITY_LABELS[value],
                  }))}
                />
                <TicketWhenField />
                <TicketWhenSubmit label="פתיחת קריאה" />
              </div>
            </FormCard>
          )}
          <CancelLink href={ticketsHref({ status, siteId })} />
        </Section>
      )}

      <FilterTabs options={tabs} />

      {/*
        A plain GET form: the filter is in the address bar, so a filtered list
        can be sent to a colleague and reopened tomorrow. The status travels as
        a hidden field so choosing a site does not silently drop the tab. With
        no site list there is nothing to choose from, so the form is left out.
      */}
      {sitesRead.value !== null && (
        <form className="mb-4 flex flex-wrap items-end gap-3">
          {status !== undefined && <input type="hidden" name="status" value={status} />}
          <div className="min-w-64">
            <SelectField
              name="site_id"
              label="סינון לפי סניף"
              defaultValue={siteId ?? ''}
              options={[{ value: '', label: 'כל הסניפים' }, ...siteOptions]}
            />
          </div>
          <SubmitButton label="סינון" />
        </form>
      )}

      {ticketsRead.value === null ? (
        <ErrorPanel error={ticketsRead.error} />
      ) : (
        <ResponsiveList
          stacked={
            <StackedList
              rows={tickets}
              rowKey={(ticket) => ticket.id}
              title={titleColumn.cell}
              lines={[siteColumn, priorityColumn, visitColumn, openedColumn]}
              badge={statusColumn.cell}
              empty="אין קריאות שעונות על הסינון הזה."
            />
          }
          table={
            <DataTable
              columns={columns}
              rows={tickets}
              rowKey={(ticket) => ticket.id}
              empty="אין קריאות שעונות על הסינון הזה."
            />
          }
        />
      )}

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
