import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { generateVisits, listCustomers, listSites } from '@argaman/api-client';
import type { CustomerSummary, SiteSummary } from '@argaman/api-client';
import { SITE_STATUSES, hebrewCount } from '@argaman/shared-types';
import type { SiteStatus } from '@argaman/shared-types';

import { CollapsedSection } from '@/components/entity-ui';
import {
  CancelLink,
  DataTable,
  ErrorPanel,
  FilterTabs,
  FormCard,
  FormError,
  FormSuccess,
  LinkButton,
  PageHeader,
  RedDot,
  RowLink,
  Section,
  StatusBadge,
  SubmitButton,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstantDate, orDash } from '@/lib/format';
import { STATUS_LABELS, labelFor } from '@/lib/labels';
import { runAction, withError } from '@/lib/forms';

export const dynamic = 'force-dynamic';

/**
 * Customers: a list of customers, and the same customers seen through their
 * sites.
 *
 * The first view is the customers themselves, each row carrying only what
 * identifies one (round 2c principle 8): the name, how many branches, and
 * whether it is active. The legal name is the invoice's business and lives on
 * the card. `GET /customers` is read under the matrix's `sites` row, so the
 * same roles reach this view as reached the site list.
 *
 * The second view (`?view=sites`) is the site list as it always was. The work
 * is organised by site: a plan, a schedule, a balance and a technician all
 * belong to a branch rather than to the company that owns it. Every site row
 * carries its customer's name, and the name opens the customer card, which
 * groups that customer's sites (owner decision, 2026-09-23). A `status` filter
 * belongs to the site list alone, so it selects this view as well: a link made
 * before the customer view existed (`/customers?status=active`, from the
 * dashboard) still lands on the sites it filtered.
 *
 * Adding a customer starts from the one button at the top and goes through
 * the set-up wizard (`/customers/new`, owner instruction, round 2a item 9).
 * Adding a branch happens in context (principle 10): on the customer's own
 * card, which is where "הוספת סניף" now lives.
 *
 * The third view (`?view=archived`) is "בארכיון" (owner instruction, round
 * 2a item 4, 2026-09-29): the customers management archived, with when and
 * why, and the way back to each card, where "החזרה מהארכיון" is. The
 * customer view leaves them out, so the list is the customers being served.
 *
 * Under "עוד פעולות": filling the rolling window for every site at once
 * (round 2c item 2) — the schedule screen's own trigger became per-day work,
 * and the bulk run moved here, behind a second step.
 */

const PAGE_SIZE = 100;

function isSiteStatus(value: string | undefined): value is SiteStatus {
  return value !== undefined && (SITE_STATUSES as readonly string[]).includes(value);
}

/** The customer list, from its start or from a cursor. */
function customersHref(cursor?: string): string {
  return cursor === undefined
    ? '/customers'
    : `/customers?${new URLSearchParams({ cursor }).toString()}`;
}

/** The archived customers ("בארכיון"), from their start or from a cursor. */
function archivedHref(cursor?: string): string {
  const query = new URLSearchParams({ view: 'archived' });
  if (cursor !== undefined) query.set('cursor', cursor);
  return `/customers?${query.toString()}`;
}

/** The site list: it names its view, so "הכול" and paging stay on the sites. */
function sitesHref(status: SiteStatus | undefined, cursor?: string): string {
  const query = new URLSearchParams({ view: 'sites' });
  if (status !== undefined) query.set('status', status);
  if (cursor !== undefined) query.set('cursor', cursor);
  return `/customers?${query.toString()}`;
}

/**
 * "יצירת ביקורים לכל הסניפים" — the same `POST /scheduling/generate` the
 * schedule screen runs for one site, with no site named: every site with a
 * plan in force gets its rolling half-year filled. Safe to run twice (Doc 2
 * §11): the generator is deterministic, so a second run creates nothing and
 * says so.
 */
async function generateAll() {
  'use server';

  let created = 0;
  let sites = 0;

  const failure = await runAction(async () => {
    const result = await generateVisits(serverApiClient(), {});
    created = result.visits_created;
    sites = result.sites;
  });

  revalidatePath('/customers');
  revalidatePath('/scheduling');

  if (failure !== null) redirect(withError('/customers?generate=all', failure));
  redirect(`/customers?done=generated&created=${String(created)}&sites=${String(sites)}`);
}

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{
    view?: string;
    status?: string;
    cursor?: string;
    error?: string;
    done?: string;
    created?: string;
    sites?: string;
    generate?: string;
  }>;
}) {
  const params = await searchParams;
  // Asked for by name, or implied by a status filter, which only sites have.
  const showSites = params.view === 'sites' || params.status !== undefined;
  const showArchived = !showSites && params.view === 'archived';
  const status = isSiteStatus(params.status) ? params.status : undefined;
  const actor = await currentActor();
  const mayCreate = hasRole(actor, ['owner_admin', 'office_staff']);
  // The generation job is authorised as site_plans/create, as on the schedule.
  const mayGenerate = hasRole(actor, ['owner_admin', 'office_staff']);
  const generating = mayGenerate && params.generate === 'all';

  let sites: SiteSummary[];
  let customerRows: CustomerSummary[];
  let nextCursor: string | null;

  try {
    const client = serverApiClient();
    const cursor = params.cursor ?? null;
    // One list per view.
    const [sitePage, customerListPage] = await Promise.all([
      showSites ? listSites(client, { status, cursor, limit: PAGE_SIZE }) : null,
      showSites
        ? null
        : listCustomers(client, {
            cursor,
            limit: PAGE_SIZE,
            ...(showArchived ? { status: 'cancelled' } : {}),
          }),
    ]);
    sites = sitePage?.items ?? [];
    // An archived customer is listed under "בארכיון", not among those served.
    customerRows = (customerListPage?.items ?? []).filter(
      (customer) => showArchived || customer.status !== 'cancelled',
    );
    nextCursor = (sitePage ?? customerListPage)?.meta.next_cursor ?? null;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  /*
   * A customer row carries what identifies and selects (principle 8): the
   * name, the branch count in working Hebrew, the state. The legal name is on
   * the card.
   */
  const customerColumns: readonly Column<CustomerSummary>[] = [
    {
      header: 'לקוח',
      cell: (customer) => <RowLink href={`/customers/c/${customer.id}`} label={customer.name} />,
    },
    {
      header: 'סניפים',
      cell: (customer) => hebrewCount(customer.site_count, 'סניף אחד', 'סניפים'),
      numeric: true,
    },
    {
      header: 'מצב',
      cell: (customer) => (
        <StatusBadge status={customer.status} label={labelFor(STATUS_LABELS, customer.status)} />
      ),
    },
  ];

  const archivedColumns: readonly Column<CustomerSummary>[] = [
    {
      header: 'לקוח',
      cell: (customer) => <RowLink href={`/customers/c/${customer.id}`} label={customer.name} />,
    },
    {
      header: 'סניפים',
      cell: (customer) => hebrewCount(customer.site_count, 'סניף אחד', 'סניפים'),
      numeric: true,
    },
    { header: 'בארכיון מאז', cell: (customer) => formatInstantDate(customer.archived_at) },
    { header: 'סיבה', cell: (customer) => orDash(customer.archived_reason) },
  ];

  const siteColumns: readonly Column<SiteSummary>[] = [
    {
      header: 'לקוח',
      cell: (site) => (
        <RowLink href={`/customers/c/${site.customer_id}`} label={site.customer_name} />
      ),
    },
    {
      header: 'סניף',
      cell: (site) => (
        <span className="flex items-center gap-2">
          <RowLink href={`/customers/${site.id}`} label={site.name} />
          {site.has_open_sos === true ? <RedDot /> : null}
        </span>
      ),
    },
    { header: 'כתובת', cell: (site) => site.address },
    { header: 'אזור שירות', cell: (site) => orDash(site.service_area) },
    {
      header: 'מצב',
      cell: (site) => (
        <StatusBadge status={site.status} label={labelFor(STATUS_LABELS, site.status)} />
      ),
    },
  ];

  const views: FilterOption[] = [
    { href: customersHref(), label: 'לקוחות', active: !showSites && !showArchived },
    { href: sitesHref(undefined), label: 'סניפים', active: showSites },
    { href: archivedHref(), label: 'בארכיון', active: showArchived },
  ];

  const tabs: FilterOption[] = [
    { href: sitesHref(undefined), label: 'הכול', active: status === undefined },
    ...SITE_STATUSES.map((value) => ({
      href: sitesHref(value),
      label: labelFor(STATUS_LABELS, value),
      active: status === value,
    })),
  ];

  return (
    <>
      <PageHeader
        title="לקוחות"
        description={
          showSites
            ? 'כל הסניפים בתחום האחריות, לפי שם הסניף. שם הלקוח פותח את כרטיס הלקוח עם כל הסניפים שלו.'
            : showArchived
              ? 'לקוחות שהועברו לארכיון: הביקורים העתידיים שלהם בוטלו, והחיובים וההיסטוריה נשמרו. ההחזרה מהארכיון נעשית בכרטיס הלקוח.'
              : 'כל הלקוחות, לפי שם. שם הלקוח פותח את כרטיס הלקוח עם כל הסניפים שלו; סניף חדש מוסיפים משם.'
        }
        {...(mayCreate ? { actions: <LinkButton href="/customers/new" label="לקוח חדש" /> } : {})}
      />

      <FilterTabs options={views} />

      <FormError code={params.error} />
      <FormSuccess
        message={
          params.done === 'generated'
            ? `יצירת הביקורים הסתיימה. נוצרו ${params.created ?? '0'} ביקורים ב-${params.sites ?? '0'} סניפים.`
            : undefined
        }
      />

      {generating && (
        <Section title="יצירת ביקורים לכל הסניפים">
          <FormCard
            title="מילוי החלון המתגלגל לכל הסניפים"
            description="מהיום ועד 6 חודשים קדימה, לכל הסניפים. הביקורים נוצרים מהתבניות של כל מסלול בתוקף; הרצה חוזרת אינה יוצרת כפילות ומדווחת אפס."
            action={generateAll}
          >
            <SubmitButton label="יצירת ביקורים" />
          </FormCard>
          <CancelLink href="/customers" />
        </Section>
      )}

      {showSites ? (
        <>
          <FilterTabs options={tabs} />

          <DataTable
            columns={siteColumns}
            rows={sites}
            rowKey={(site) => site.id}
            empty="אין סניפים שעונים על הסינון הזה."
          />
        </>
      ) : showArchived ? (
        <DataTable
          columns={archivedColumns}
          rows={customerRows}
          rowKey={(customer) => customer.id}
          empty="אין לקוחות בארכיון."
        />
      ) : (
        <DataTable
          columns={customerColumns}
          rows={customerRows}
          rowKey={(customer) => customer.id}
          empty="אין לקוחות להצגה."
        />
      )}

      {(nextCursor !== null || params.cursor !== undefined) && (
        <FilterTabs
          options={[
            ...(params.cursor !== undefined
              ? [
                  {
                    href: showSites
                      ? sitesHref(status)
                      : showArchived
                        ? archivedHref()
                        : customersHref(),
                    label: 'חזרה לתחילת הרשימה',
                    active: false,
                  },
                ]
              : []),
            ...(nextCursor !== null
              ? [
                  {
                    href: showSites
                      ? sitesHref(status, nextCursor)
                      : showArchived
                        ? archivedHref(nextCursor)
                        : customersHref(nextCursor),
                    label: showSites ? 'לסניפים הבאים' : 'ללקוחות הבאים',
                    active: false,
                  },
                ]
              : []),
          ]}
        />
      )}

      {mayGenerate && !generating && (
        <Section>
          <CollapsedSection summary="עוד פעולות">
            <p className="py-1 text-sm">
              <RowLink href="/customers?generate=all" label="יצירת ביקורים לכל הסניפים" />
              <span className="block text-xs text-muted">
                מילוי החלון המתגלגל — מהיום ועד 6 חודשים קדימה, לכל הסניפים עם מסלול בתוקף.
              </span>
            </p>
          </CollapsedSection>
        </Section>
      )}
    </>
  );
}
