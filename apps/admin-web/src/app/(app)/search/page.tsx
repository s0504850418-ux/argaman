import { search } from '@argaman/api-client';
import type { SearchResults } from '@argaman/api-client';
import {
  LEAD_SOURCE_LABELS,
  LEAD_STAGE_LABELS,
  employeePermissionScope,
} from '@argaman/shared-types';

import {
  Card,
  DataTable,
  ErrorPanel,
  PageHeader,
  PhoneLink,
  RowLink,
  Section,
  StatusBadge,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstant, formatTime, orDash } from '@/lib/format';
import {
  STATUS_LABELS,
  TICKET_PRIORITY_LABELS,
  TICKET_STATUS_LABELS,
  VISIT_STATUS_LABELS,
  labelFor,
} from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * One term, five kinds of answer.
 *
 * Matching is a plain case-insensitive substring, so a per-cent sign is a
 * character rather than a wildcard and a search for `100%` finds the site with
 * that in its name. Nothing here is stemmed or fuzzy: over one company's
 * customers, an exact substring is both fast enough and predictable, which
 * matters more than cleverness when somebody is looking for a specific branch.
 *
 * A visit has no text of its own, so it matches on its site or its date. That
 * is what a person actually knows about one.
 *
 * Leads are the group somebody most often wants when a company name returns
 * nothing — "we spoke to them last spring" is a lead, not a customer. It is
 * also the only group narrower than the search itself: a senior technician may
 * search and may not read leads, so for them it is present and empty rather
 * than absent.
 */

type CustomerHit = SearchResults['customers'][number];
type SiteHit = SearchResults['sites'][number];
type TicketHit = SearchResults['tickets'][number];
type VisitHit = SearchResults['visits'][number];
type LeadHit = SearchResults['leads'][number];

const MINIMUM_TERM = 2;

export default async function SearchPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { q } = await searchParams;
  const term = (q ?? '').trim();
  const actor = await currentActor();

  // The same rule the server applies (global_search in the matrix): a role
  // that may not search is told so, instead of shown a refusal (F-03).
  if (
    actor === null ||
    actor.actor_type !== 'employee' ||
    employeePermissionScope(actor.role, 'global_search', 'read') === 'none'
  ) {
    return (
      <>
        <PageHeader title="חיפוש" />
        <Card>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            החיפוש הכללי פתוח למשרד, להנהלה ולטכנאי בכיר.
          </p>
        </Card>
      </>
    );
  }

  if (term.length < MINIMUM_TERM) {
    return (
      <>
        <PageHeader title="חיפוש" />
        <Card>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            יש להזין לפחות שני תווים. תו בודד מתאים כמעט לכל דבר, ותוצאה כזו אינה אומרת דבר.
          </p>
        </Card>
      </>
    );
  }

  let results: SearchResults;

  try {
    results = await search(serverApiClient(), { q: term });
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const total =
    results.customers.length +
    results.sites.length +
    results.leads.length +
    results.tickets.length +
    results.visits.length;

  const customerColumns: readonly Column<CustomerHit>[] = [
    { header: 'לקוח', cell: (row) => row.name },
    { header: 'שם רשמי', cell: (row) => orDash(row.legal_name) },
    { header: 'אתרים', cell: (row) => String(row.site_count), numeric: true },
    {
      header: 'סטטוס',
      cell: (row) => (
        <StatusBadge status={row.status} label={labelFor(STATUS_LABELS, row.status)} />
      ),
    },
  ];

  const siteColumns: readonly Column<SiteHit>[] = [
    { header: 'אתר', cell: (row) => <RowLink href={`/customers/${row.id}`} label={row.name} /> },
    { header: 'לקוח', cell: (row) => row.customer_name },
    { header: 'כתובת', cell: (row) => row.address },
    {
      header: 'סטטוס',
      cell: (row) => (
        <StatusBadge status={row.status} label={labelFor(STATUS_LABELS, row.status)} />
      ),
    },
  ];

  const leadColumns: readonly Column<LeadHit>[] = [
    {
      header: 'העסק',
      cell: (row) => <RowLink href={`/crm/leads/${row.id}`} label={row.business_name} />,
    },
    { header: 'איש קשר', cell: (row) => orDash(row.contact_name) },
    { header: 'טלפון', cell: (row) => <PhoneLink phone={row.phone} /> },
    { header: 'שלב', cell: (row) => labelFor(LEAD_STAGE_LABELS, row.stage) },
    { header: 'מקור', cell: (row) => labelFor(LEAD_SOURCE_LABELS, row.source) },
    {
      // A lead that became a customer is usually what somebody searching an
      // old company name is actually looking for.
      header: 'הומר',
      cell: (row) =>
        row.converted_site_id === null ? (
          '—'
        ) : (
          <RowLink href={`/customers/${row.converted_site_id}`} label="כרטיס האתר" />
        ),
    },
  ];

  const ticketColumns: readonly Column<TicketHit>[] = [
    { header: 'קריאה', cell: (row) => <RowLink href={`/tickets/${row.id}`} label={row.title} /> },
    { header: 'אתר', cell: (row) => row.site_name },
    {
      header: 'סטטוס',
      cell: (row) => (
        <StatusBadge status={row.status} label={labelFor(TICKET_STATUS_LABELS, row.status)} />
      ),
    },
    { header: 'דחיפות', cell: (row) => labelFor(TICKET_PRIORITY_LABELS, row.priority) },
    { header: 'נפתחה', cell: (row) => formatInstant(row.created_at) },
  ];

  const visitColumns: readonly Column<VisitHit>[] = [
    {
      header: 'ביקור',
      cell: (row) => (
        <RowLink
          href={`/scheduling/${row.id}`}
          label={`${formatDate(row.scheduled_date)} ${formatTime(row.scheduled_start_time)}`}
        />
      ),
    },
    { header: 'אתר', cell: (row) => row.site_name },
    {
      header: 'סטטוס',
      cell: (row) => (
        <StatusBadge status={row.status} label={labelFor(VISIT_STATUS_LABELS, row.status)} />
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title={`חיפוש · ${term}`}
        description={`${String(total)} תוצאות. ההתאמה היא הכלה מדויקת של הטקסט, ללא תווים כלליים.`}
      />

      <Section title="לקוחות">
        {/*
          A customer has no screen of its own — the work is organised by site —
          so the row is not a link. The sites below are the way in.
        */}
        <DataTable
          columns={customerColumns}
          rows={results.customers}
          rowKey={(row) => row.id}
          empty="אין לקוחות שמתאימים לחיפוש."
        />
      </Section>

      <Section title="אתרים">
        <DataTable
          columns={siteColumns}
          rows={results.sites}
          rowKey={(row) => row.id}
          empty="אין אתרים שמתאימים לחיפוש."
        />
      </Section>

      <Section title="לידים">
        <DataTable
          columns={leadColumns}
          rows={results.leads}
          rowKey={(lead) => lead.id}
          empty="אין לידים שתואמים."
        />
      </Section>

      <Section title="קריאות">
        <DataTable
          columns={ticketColumns}
          rows={results.tickets}
          rowKey={(row) => row.id}
          empty="אין קריאות שמתאימות לחיפוש."
        />
      </Section>

      <Section title="ביקורים">
        <DataTable
          columns={visitColumns}
          rows={results.visits}
          rowKey={(row) => row.id}
          empty="אין ביקורים שמתאימים לחיפוש."
        />
      </Section>
    </>
  );
}
