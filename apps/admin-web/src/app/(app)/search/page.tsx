import type { ReactNode } from 'react';

import { search } from '@argaman/api-client';
import type { SearchResults } from '@argaman/api-client';
import {
  LEAD_SOURCE_LABELS,
  LEAD_STAGE_LABELS,
  employeePermissionScope,
} from '@argaman/shared-types';

import { SearchForm } from '@/components/entity-ui';
import {
  Card,
  EmptyState,
  PageHeader,
  ErrorPanel,
  PhoneLink,
  RowLink,
  Section,
  StatusBadge,
} from '@/components/ui';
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
 *
 * Round 2c: the search box itself sits on top (icon, no heading), and the
 * answers are compact rows grouped by kind — press a row to open the record.
 * A group with nothing in it says nothing; one empty sentence covers them all.
 */

type CustomerHit = SearchResults['customers'][number];
type SiteHit = SearchResults['sites'][number];
type TicketHit = SearchResults['tickets'][number];
type VisitHit = SearchResults['visits'][number];
type LeadHit = SearchResults['leads'][number];

const MINIMUM_TERM = 2;

/** One answer: what it is (the link), its state, and the line that places it. */
function HitRow({ title, badge, meta }: { title: ReactNode; badge?: ReactNode; meta?: ReactNode }) {
  return (
    <li className="rounded-md border border-line bg-white px-3.5 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-heading text-sm font-bold">{title}</span>
        {badge}
      </div>
      {meta !== undefined && <div className="mt-0.5 text-xs text-muted">{meta}</div>}
    </li>
  );
}

function HitList({ children }: { children: ReactNode }) {
  return <ul className="space-y-2">{children}</ul>;
}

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
    actor?.actor_type !== 'employee' ||
    employeePermissionScope(actor.role, 'global_search', 'read') === 'none'
  ) {
    return (
      <>
        <PageHeader title="חיפוש" />
        <Card>
          <p className="text-sm text-muted">החיפוש הכללי פתוח למשרד, להנהלה ולטכנאי בכיר.</p>
        </Card>
      </>
    );
  }

  if (term.length < MINIMUM_TERM) {
    return (
      <>
        <PageHeader title="חיפוש" />
        <SearchForm action="/search" defaultValue={term} />
        <Section>
          <Card>
            <p className="text-sm text-muted">
              יש להזין לפחות שני תווים. תו בודד מתאים כמעט לכל דבר, ותוצאה כזו אינה אומרת דבר.
            </p>
          </Card>
        </Section>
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

  return (
    <>
      <PageHeader
        title="חיפוש"
        description={`${String(total)} תוצאות. ההתאמה היא הכלה מדויקת של הטקסט, ללא תווים כלליים.`}
      />

      <SearchForm action="/search" defaultValue={term} />

      {total === 0 && (
        <Section>
          <EmptyState label="לא נמצאו לקוחות, סניפים, לידים, קריאות או ביקורים שמתאימים לחיפוש." />
        </Section>
      )}

      {results.customers.length > 0 && (
        <Section title={`לקוחות · ${String(results.customers.length)}`}>
          <HitList>
            {results.customers.map((row: CustomerHit) => (
              <HitRow
                key={row.id}
                title={<RowLink href={`/customers/c/${row.id}`} label={row.name} />}
                badge={
                  <StatusBadge status={row.status} label={labelFor(STATUS_LABELS, row.status)} />
                }
                meta={`${orDash(row.legal_name)} · ${String(row.site_count)} סניפים`}
              />
            ))}
          </HitList>
        </Section>
      )}

      {results.sites.length > 0 && (
        <Section title={`סניפים · ${String(results.sites.length)}`}>
          <HitList>
            {results.sites.map((row: SiteHit) => (
              <HitRow
                key={row.id}
                title={<RowLink href={`/customers/${row.id}`} label={row.name} />}
                badge={
                  <StatusBadge status={row.status} label={labelFor(STATUS_LABELS, row.status)} />
                }
                meta={`${row.customer_name} · ${row.address}`}
              />
            ))}
          </HitList>
        </Section>
      )}

      {results.leads.length > 0 && (
        <Section title={`לידים · ${String(results.leads.length)}`}>
          <HitList>
            {results.leads.map((row: LeadHit) => (
              <HitRow
                key={row.id}
                title={<RowLink href={`/crm/leads/${row.id}`} label={row.business_name} />}
                meta={
                  <>
                    {orDash(row.contact_name)} · {labelFor(LEAD_STAGE_LABELS, row.stage)} ·{' '}
                    {labelFor(LEAD_SOURCE_LABELS, row.source)} · <PhoneLink phone={row.phone} />
                    {row.converted_site_id !== null && (
                      <>
                        {' · '}
                        {/* A lead that became a customer is usually what somebody
                            searching an old company name is actually looking for. */}
                        <RowLink href={`/customers/${row.converted_site_id}`} label="כרטיס הסניף" />
                      </>
                    )}
                  </>
                }
              />
            ))}
          </HitList>
        </Section>
      )}

      {results.tickets.length > 0 && (
        <Section title={`קריאות · ${String(results.tickets.length)}`}>
          <HitList>
            {results.tickets.map((row: TicketHit) => (
              <HitRow
                key={row.id}
                title={<RowLink href={`/tickets/${row.id}`} label={row.title} />}
                badge={
                  <StatusBadge
                    status={row.status}
                    label={labelFor(TICKET_STATUS_LABELS, row.status)}
                  />
                }
                meta={`${row.site_name} · ${labelFor(TICKET_PRIORITY_LABELS, row.priority)} · ${formatInstant(row.created_at)}`}
              />
            ))}
          </HitList>
        </Section>
      )}

      {results.visits.length > 0 && (
        <Section title={`ביקורים · ${String(results.visits.length)}`}>
          <HitList>
            {results.visits.map((row: VisitHit) => (
              <HitRow
                key={row.id}
                title={
                  <RowLink
                    href={`/scheduling/${row.id}`}
                    label={`${formatDate(row.scheduled_date)} ${formatTime(row.scheduled_start_time)}`}
                  />
                }
                badge={
                  <StatusBadge
                    status={row.status}
                    label={labelFor(VISIT_STATUS_LABELS, row.status)}
                  />
                }
                meta={row.site_name}
              />
            ))}
          </HitList>
        </Section>
      )}
    </>
  );
}
