import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { createTicket, listEmployees, listSites, listTickets } from '@argaman/api-client';
import type { SiteSummary, TicketSummary } from '@argaman/api-client';
import { businessDate } from '@argaman/business-rules';
import { groupRowsBySite, sosDescriptionFromTicket } from '@argaman/client-core';
import { TICKET_PRIORITIES, TICKET_STATUSES } from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';
import { createTicketSchema } from '@argaman/shared-validation';

import {
  CancelLink,
  DateField,
  EmptyState,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  StatusBadge,
  TextAreaField,
  TextField,
} from '@/components/ui';
import { CustomerSiteFormField } from '@/components/customer-site-field';
import { FilterPanel, GroupHeading, SearchForm } from '@/components/entity-ui';
import { TicketWhenField, TicketWhenSubmit } from '@/components/ticket-when-field';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant } from '@/lib/format';
import {
  customerSiteField,
  optionalTextField,
  runAction,
  textField,
  withDone,
  withError,
} from '@/lib/forms';
import { TICKET_PRIORITY_LABELS, TICKET_STATUS_LABELS } from '@/lib/labels';
import { newChangeId } from '@/lib/portal';
import { softRead } from '@/lib/soft-read';

export const dynamic = 'force-dynamic';

/**
 * Every ticket in the tenant, in the round-2c list language: one search box,
 * one "סינון" panel of closed fields, and the rows nested business ← site
 * (principle 9) with the open and urgent work first.
 *
 * A ticket carries `site_id` and no site name — the API deliberately keeps the
 * ticket payload to the ticket — so the sites are read once and joined here.
 * The join also powers the customer and service-area filters, which narrow
 * the fetched page on this side. The technician filter is the server's own
 * since round 2d (item 1.2): only tickets riding a visit the chosen employee
 * is actually assigned to.
 */

const PAGE_SIZE = 50;

function isTicketStatus(value: string | undefined): value is TicketStatus {
  return value !== undefined && (TICKET_STATUSES as readonly string[]).includes(value);
}

interface TicketFilters {
  q?: string | undefined;
  status?: TicketStatus | undefined;
  customer?: string | undefined;
  siteId?: string | undefined;
  area?: string | undefined;
  tech?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  cursor?: string | undefined;
}

/** A link back to this screen with the filters that are actually set. */
function ticketsHref(params: TicketFilters): string {
  const query = new URLSearchParams();
  if (params.q !== undefined && params.q !== '') query.set('q', params.q);
  if (params.status !== undefined) query.set('status', params.status);
  if (params.customer !== undefined && params.customer !== '')
    query.set('customer', params.customer);
  if (params.siteId !== undefined && params.siteId !== '') query.set('site_id', params.siteId);
  if (params.area !== undefined && params.area !== '') query.set('area', params.area);
  if (params.tech !== undefined && params.tech !== '') query.set('tech', params.tech);
  if (params.from !== undefined && params.from !== '') query.set('from', params.from);
  if (params.to !== undefined && params.to !== '') query.set('to', params.to);
  if (params.cursor !== undefined) query.set('cursor', params.cursor);
  const text = query.toString();
  return text === '' ? '/tickets' : `/tickets?${text}`;
}

/** The set filters, as hidden inputs for the search form. */
function hiddenFilters(filters: TicketFilters): Record<string, string> {
  const hidden: Record<string, string> = {};
  if (filters.status !== undefined) hidden['status'] = filters.status;
  if (filters.customer !== undefined && filters.customer !== '')
    hidden['customer'] = filters.customer;
  if (filters.siteId !== undefined && filters.siteId !== '') hidden['site_id'] = filters.siteId;
  if (filters.area !== undefined && filters.area !== '') hidden['area'] = filters.area;
  if (filters.tech !== undefined && filters.tech !== '') hidden['tech'] = filters.tech;
  if (filters.from !== undefined && filters.from !== '') hidden['from'] = filters.from;
  if (filters.to !== undefined && filters.to !== '') hidden['to'] = filters.to;
  return hidden;
}

/**
 * Opening a ticket on behalf of a customer.
 *
 * The matrix's own `tickets (C on behalf of customer)` row, held by the office
 * and management. Since round 2c the trigger lives on the site's card —
 * creation happens in context (principle 10) — and this page keeps the step
 * itself working for the links that open it: `/tickets?new=1&site_id=…`.
 */
async function openTicket(formData: FormData) {
  'use server';

  const parsed = createTicketSchema.safeParse({
    site_id: customerSiteField(formData),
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

/** The still-open statuses, first on the board. */
const OPEN_STATUSES: readonly TicketStatus[] = ['open', 'assigned_to_visit', 'in_progress'];

/** Urgent before regular inside the open group. */
const PRIORITY_RANK: Readonly<Record<string, number>> = { sos: 0, high: 1, normal: 2, low: 3 };

export default async function TicketsPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    status?: string;
    customer?: string;
    site_id?: string;
    area?: string;
    tech?: string;
    from?: string;
    to?: string;
    cursor?: string;
    error?: string;
    done?: string;
    new?: string;
  }>;
}) {
  const params = await searchParams;
  const adding = params.new === '1';
  const filters: TicketFilters = {
    q: params.q === '' ? undefined : params.q,
    status: isTicketStatus(params.status) ? params.status : undefined,
    customer: params.customer === '' ? undefined : params.customer,
    siteId: params.site_id === '' ? undefined : params.site_id,
    area: params.area === '' ? undefined : params.area,
    tech: params.tech === '' ? undefined : params.tech,
    from: params.from === '' ? undefined : params.from,
    to: params.to === '' ? undefined : params.to,
  };
  const client = serverApiClient();

  /*
   * Three reads in one round trip, and each may fail on its own. The site
   * list is a join for the names and the filters; a role the matrix does not
   * let list sites still gets its tickets, with the site heading blank,
   * rather than a refusal in place of the whole screen.
   */
  const [actor, ticketsRead, sitesRead, employeesRead] = await Promise.all([
    currentActor(),
    softRead(() =>
      listTickets(client, {
        status: filters.status,
        site_id: filters.siteId,
        technician_id: filters.tech,
        cursor: params.cursor ?? null,
        limit: PAGE_SIZE,
      }),
    ),
    softRead(() => listSites(client, { limit: 200 })),
    softRead(() => listEmployees(client)),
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

  const siteById = new Map(sites.map((site) => [site.id, site]));

  // The closed choice lists of the filter panel: customers, sites grouped
  // under their customer (principle 2) and service areas from the one sites
  // read; the technicians from the employees read, because since round 2d the
  // filter asks about actual assignment, not the site's regular technician.
  const customers = [...new Map(sites.map((site) => [site.customer_id, site.customer_name]))];
  const panelCustomer =
    filters.customer ??
    (filters.siteId === undefined ? undefined : siteById.get(filters.siteId)?.customer_id);
  const panelCustomerSites =
    panelCustomer === undefined ? [] : sites.filter((site) => site.customer_id === panelCustomer);
  const areas = [
    ...new Set(sites.map((site) => site.service_area).filter((area): area is string => !!area)),
  ];
  const technicians = (employeesRead.value ?? [])
    .filter((employee) => employee.role === 'technician' || employee.role === 'senior_technician')
    .map((employee) => [employee.id, employee.full_name] as const);

  /** The joined filters this side of the API: text, customer, area, dates. */
  const matches = (ticket: TicketSummary): boolean => {
    const site = siteById.get(ticket.site_id);
    if (filters.customer !== undefined && site?.customer_id !== filters.customer) return false;
    if (filters.area !== undefined && site?.service_area !== filters.area) return false;
    // The business date the ticket was opened on, compared as ISO strings.
    const openedOn = businessDate(new Date(ticket.created_at));
    if (filters.from !== undefined && openedOn < filters.from) return false;
    if (filters.to !== undefined && openedOn > filters.to) return false;
    if (filters.q !== undefined) {
      const haystack =
        `${ticket.title} ${ticket.description ?? ''} ${site?.name ?? ''} ${site?.customer_name ?? ''}`.toLowerCase();
      if (!haystack.includes(filters.q.toLowerCase())) return false;
    }
    return true;
  };

  // Open and urgent first (principle 8): the still-open work leads, urgent
  // before regular inside it, and the fetched order (newest first) breaks ties.
  const shown = tickets
    .filter(matches)
    .map((ticket, index) => ({ ticket, index }))
    .sort((left, right) => {
      const leftOpen = OPEN_STATUSES.includes(left.ticket.status) ? 0 : 1;
      const rightOpen = OPEN_STATUSES.includes(right.ticket.status) ? 0 : 1;
      if (leftOpen !== rightOpen) return leftOpen - rightOpen;
      if (leftOpen === 0) {
        const byPriority =
          (PRIORITY_RANK[left.ticket.priority] ?? 9) - (PRIORITY_RANK[right.ticket.priority] ?? 9);
        if (byPriority !== 0) return byPriority;
      }
      return left.index - right.index;
    })
    .map((entry) => entry.ticket);

  // Business ← site ← ticket (principle 9), the same shaping as the app's.
  const grouped = groupRowsBySite(shown, (ticket) => {
    const site = siteById.get(ticket.site_id);
    return {
      customerId: site?.customer_id ?? ticket.site_id,
      customerName: site?.customer_name ?? '',
      siteId: ticket.site_id,
      siteName: site?.name ?? '',
    };
  });

  const activeCount =
    (filters.status !== undefined ? 1 : 0) +
    (filters.customer !== undefined ? 1 : 0) +
    (filters.siteId !== undefined ? 1 : 0) +
    (filters.area !== undefined ? 1 : 0) +
    (filters.tech !== undefined ? 1 : 0) +
    (filters.from !== undefined || filters.to !== undefined ? 1 : 0);

  return (
    <>
      <PageHeader title="תקלות" description="כל התקלות במערכת. הפתוחות והדחופות קודם." />

      <FormError code={params.error} />
      <FormSuccess message={params.done === '1' ? 'התקלה נפתחה.' : undefined} />

      {/* Reached from the site card's "תקלה חדשה" (`/tickets?new=1&site_id=…`,
          principle 10). The page itself no longer offers a trigger. */}
      {mayOpen && adding && (
        <Section title="פתיחת תקלה על שם לקוח">
          {sitesRead.value === null ? (
            // The form cannot be filled in without a site to put on it, so the
            // reason the sites did not come stands where the form would be.
            <ErrorPanel error={sitesRead.error} />
          ) : (
            <FormCard
              title="תקלה חדשה"
              description="ללקוח שהתקשר. התקלה תשויך לביקור הקרוב בסניף, או תישאר פתוחה עד שהמשרד ישבץ אותה."
              action={openTicket}
            >
              <HiddenField name="client_change_id" value={newChangeId()} />
              <div className="group space-y-3">
                <CustomerSiteFormField
                  sites={sites}
                  required
                  defaultSiteId={filters.siteId ?? null}
                />
                <TextField
                  name="title"
                  label="נושא התקלה"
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
                <TicketWhenSubmit label="פתיחת תקלה" />
              </div>
            </FormCard>
          )}
          <CancelLink href={ticketsHref(filters)} />
        </Section>
      )}

      <div className="mb-4 space-y-3">
        <SearchForm
          action="/tickets"
          defaultValue={filters.q ?? ''}
          hidden={hiddenFilters(filters)}
        />

        <FilterPanel
          action="/tickets"
          activeCount={activeCount}
          clearHref={ticketsHref({ q: filters.q })}
          {...(filters.q === undefined ? {} : { hidden: { q: filters.q } })}
        >
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <SelectField
              name="status"
              label="סטטוס"
              defaultValue={filters.status ?? ''}
              options={[
                { value: '', label: 'הכול' },
                ...TICKET_STATUSES.map((value) => ({
                  value,
                  label: TICKET_STATUS_LABELS[value],
                })),
              ]}
            />
            <SelectField
              name="customer"
              label="לקוח (עסק)"
              defaultValue={panelCustomer ?? ''}
              options={[
                { value: '', label: 'כל הלקוחות' },
                ...customers.map(([id, name]) => ({ value: id, label: name })),
              ]}
            />
            {panelCustomerSites.length > 1 ? (
              <SelectField
                name="site_id"
                label="סניף"
                defaultValue={filters.siteId ?? ''}
                options={[
                  { value: '', label: 'כל הסניפים' },
                  ...panelCustomerSites.map((site) => ({ value: site.id, label: site.name })),
                ]}
              />
            ) : null}
            <SelectField
              name="area"
              label="אזור שירות"
              defaultValue={filters.area ?? ''}
              options={[
                { value: '', label: 'כל האזורים' },
                ...areas.map((area) => ({ value: area, label: area })),
              ]}
            />
            <SelectField
              name="tech"
              label="טכנאי"
              defaultValue={filters.tech ?? ''}
              options={[
                { value: '', label: 'כל הטכנאים' },
                ...technicians.map(([id, name]) => ({ value: id, label: name })),
              ]}
            />
            <div className="grid grid-cols-2 gap-3">
              <DateField name="from" label="מתאריך" defaultValue={filters.from ?? ''} />
              <DateField name="to" label="עד תאריך" defaultValue={filters.to ?? ''} />
            </div>
          </div>
        </FilterPanel>
      </div>

      {ticketsRead.value === null ? (
        <ErrorPanel error={ticketsRead.error} />
      ) : grouped.length === 0 ? (
        <EmptyState label="אין תקלות שעונות על הסינון הזה." />
      ) : (
        <div className="space-y-1">
          {grouped.map((business) => (
            <div key={business.key}>
              <GroupHeading title={business.title} level="business" />
              {business.items !== undefined && <TicketRows tickets={business.items} />}
              {(business.sections ?? []).map((section) => (
                <div key={section.key}>
                  <GroupHeading title={section.title} level="site" />
                  <TicketRows tickets={section.items} />
                </div>
              ))}
            </div>
          ))}
        </div>
      )}

      {/*
        Paging is one-way. The cursor is a position in this exact ordering, so
        the only truthful links are "older" and "back to the newest"; it
        disappears by itself, because the API returns one only when the page
        came back full.
      */}
      {(nextCursor !== null || params.cursor !== undefined) && (
        <p className="mt-4 flex flex-wrap gap-4 text-sm">
          {params.cursor !== undefined && (
            <RowLink href={ticketsHref(filters)} label="חזרה לחדשות" />
          )}
          {nextCursor !== null && (
            <RowLink
              href={ticketsHref({ ...filters, cursor: nextCursor })}
              label="לתקלות ישנות יותר"
            />
          )}
        </p>
      )}
    </>
  );
}

/**
 * The rows of one site: what identifies and selects, nothing else
 * (principle 8) — the subject, one status tag, and when it was opened.
 */
function TicketRows({ tickets }: { tickets: readonly TicketSummary[] }) {
  return (
    <ul className="mt-1 mb-2 space-y-1">
      {tickets.map((ticket) => (
        <li
          key={ticket.id}
          className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-md border border-line bg-white px-3.5 py-2"
        >
          <span className="flex min-w-0 flex-wrap items-center gap-2">
            <RowLink href={`/tickets/${ticket.id}`} label={ticket.title} />
            <StatusBadge status={ticket.status} label={TICKET_STATUS_LABELS[ticket.status]} />
            {(ticket.priority === 'high' || ticket.priority === 'sos') && (
              <StatusBadge
                status={ticket.priority}
                label={TICKET_PRIORITY_LABELS[ticket.priority]}
              />
            )}
          </span>
          <span className="text-xs text-placeholder">{formatInstant(ticket.created_at)}</span>
        </li>
      ))}
    </ul>
  );
}
