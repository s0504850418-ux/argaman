import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { createSite, listCustomers, listServiceAreas, listSites } from '@argaman/api-client';
import type { CustomerSummary, SiteSummary } from '@argaman/api-client';
import { SITE_STATUSES } from '@argaman/shared-types';
import type { SiteStatus } from '@argaman/shared-types';

import {
  ActionRow,
  CancelLink,
  DataTable,
  ErrorPanel,
  FilterTabs,
  FormCard,
  FormError,
  HiddenField,
  LinkButton,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  ServiceAreaField,
  StatusBadge,
  SubmitButton,
  TextField,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstantDate, orDash } from '@/lib/format';
import { optionalTextField, runAction, serviceAreaField, textField, withError } from '@/lib/forms';
import { STATUS_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * Customers: a list of customers, and the same customers seen through their
 * sites.
 *
 * The first view is the customers themselves, each opening the customer card
 * with its sites — what the "לקוחות" menu category is (owner instruction,
 * 2026-09-27, evening). `GET /customers` is read under the matrix's `sites`
 * row, so the same roles reach this view as reached the site list.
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
 * Adding a customer who never was a lead happens here too, through the same
 * set-up conversion performs (`POST /sites`), for management and the office —
 * the matrix's `sites` (C) row, which is what it always was.
 *
 * Both ways in start from a button at the top (owner instruction, part F,
 * 2026-09-27): "לקוח חדש" opens the form for a new customer and its first
 * site, "הוספת סניף" the form for one more site of an existing customer —
 * one form at a time, above the list rather than at the bottom of it. The
 * customer card's own "הוספת סניף" arrives here with the customer chosen.
 *
 * The third view (`?view=archived`) is "בארכיון" (owner instruction, round
 * 2a item 4, 2026-09-29): the customers management archived, with when and
 * why, and the way back to each card, where "החזרה מהארכיון" is. The
 * customer view leaves them out, so the list is the customers being served.
 */

const PAGE_SIZE = 100;

type NewMode = 'customer' | 'site';

function newMode(value: string | undefined): NewMode | null {
  return value === 'customer' || value === 'site' ? value : null;
}

function newHref(mode: NewMode, customerId?: string): string {
  const query = new URLSearchParams({ new: mode });
  if (customerId !== undefined && customerId !== '') query.set('customer_id', customerId);
  return `/customers?${query.toString()}`;
}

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
 * A customer and its first site, or one more site for an existing customer.
 *
 * Lands on the new site's card: that is where the plan, the notes and the
 * people get added next, and where the office would go anyway.
 */
async function create(formData: FormData) {
  'use server';

  let siteId = '';
  const failure = await runAction(async () => {
    const created = await createSite(serverApiClient(), {
      customer_id: optionalTextField(formData, 'customer_id'),
      customer_name: optionalTextField(formData, 'customer_name'),
      legal_name: optionalTextField(formData, 'legal_name'),
      name: textField(formData, 'name'),
      address: textField(formData, 'address'),
      service_area: serviceAreaField(formData, 'service_area'),
    });
    siteId = created.id;
  });

  revalidatePath('/customers');

  // A refusal reopens the same form, so the reason is read beside it.
  const back = textField(formData, 'back');
  if (failure !== null) {
    redirect(withError(back.startsWith('/customers?new=') ? back : '/customers', failure));
  }
  redirect(`/customers/${siteId}?created=1`);
}

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{
    view?: string;
    status?: string;
    cursor?: string;
    error?: string;
    new?: string;
    customer_id?: string;
  }>;
}) {
  const params = await searchParams;
  // Asked for by name, or implied by a status filter, which only sites have.
  const showSites = params.view === 'sites' || params.status !== undefined;
  const showArchived = !showSites && params.view === 'archived';
  const status = isSiteStatus(params.status) ? params.status : undefined;
  const actor = await currentActor();
  const mayCreate = hasRole(actor, ['owner_admin', 'office_staff']);
  // Restoring is `sites` (D), management's alone; the card does it.
  const mayRestore = hasRole(actor, ['owner_admin']);
  const adding = mayCreate ? newMode(params.new) : null;

  let sites: SiteSummary[];
  let customerRows: CustomerSummary[];
  let nextCursor: string | null;
  let customers: CustomerSummary[] = [];
  let areas: string[] = [];

  try {
    const client = serverApiClient();
    const cursor = params.cursor ?? null;
    // One list per view; the form's customer choices are read as they were.
    const [sitePage, customerListPage, customerPage, areaList] = await Promise.all([
      showSites ? listSites(client, { status, cursor, limit: PAGE_SIZE }) : null,
      showSites
        ? null
        : listCustomers(client, {
            cursor,
            limit: PAGE_SIZE,
            ...(showArchived ? { status: 'cancelled' } : {}),
          }),
      mayCreate ? listCustomers(client, { limit: 200 }).catch(() => null) : Promise.resolve(null),
      mayCreate ? listServiceAreas(client).catch(() => []) : Promise.resolve([]),
    ]);
    sites = sitePage?.items ?? [];
    // An archived customer is listed under "בארכיון", not among those served.
    customerRows = (customerListPage?.items ?? []).filter(
      (customer) => showArchived || customer.status !== 'cancelled',
    );
    nextCursor = (sitePage ?? customerListPage)?.meta.next_cursor ?? null;
    customers = customerPage?.items ?? [];
    areas = areaList;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const customerColumns: readonly Column<CustomerSummary>[] = [
    {
      header: 'לקוח',
      cell: (customer) => <RowLink href={`/customers/c/${customer.id}`} label={customer.name} />,
    },
    { header: 'שם משפטי', cell: (customer) => orDash(customer.legal_name) },
    { header: 'סניפים', cell: (customer) => String(customer.site_count), numeric: true },
    {
      header: 'סטטוס',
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
    { header: 'סניפים', cell: (customer) => String(customer.site_count), numeric: true },
    { header: 'בארכיון מאז', cell: (customer) => formatInstantDate(customer.archived_at) },
    { header: 'סיבה', cell: (customer) => orDash(customer.archived_reason) },
    { header: 'הועבר על ידי', cell: (customer) => orDash(customer.archived_by_name) },
    ...(mayRestore
      ? [
          {
            header: 'החזרה',
            cell: (customer: CustomerSummary) => (
              <RowLink href={`/customers/c/${customer.id}?restore=1`} label="החזרה מהארכיון" />
            ),
          },
        ]
      : []),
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
      cell: (site) => <RowLink href={`/customers/${site.id}`} label={site.name} />,
    },
    { header: 'כתובת', cell: (site) => site.address },
    { header: 'אזור שירות', cell: (site) => orDash(site.service_area) },
    {
      header: 'סטטוס',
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
              : 'כל הלקוחות, לפי שם. שם הלקוח פותח את כרטיס הלקוח עם כל הסניפים שלו.'
        }
        {...(mayCreate && adding === null
          ? {
              actions: (
                <ActionRow>
                  <LinkButton href={newHref('customer')} label="לקוח חדש" />
                  <LinkButton href={newHref('site')} label="הוספת סניף" />
                </ActionRow>
              ),
            }
          : {})}
      />

      <FilterTabs options={views} />

      <FormError code={params.error} />

      {adding === 'customer' && (
        <Section
          title="לקוח חדש"
          description="לקוח שלא הגיע דרך ליד, והסניף הראשון שלו. אותה הקמה בדיוק כמו בהמרת ליד."
        >
          <FormCard title="לקוח וסניף ראשון" action={create}>
            <HiddenField name="back" value={newHref('customer')} />
            <TextField name="customer_name" label="שם הלקוח" required />
            <TextField
              name="legal_name"
              label="שם משפטי (לא חובה)"
              hint="זה השם שיופיע על החשבונית."
            />
            <TextField name="name" label="שם הסניף" required />
            <TextField name="address" label="כתובת" required />
            <ServiceAreaField name="service_area" areas={areas} />
            <SubmitButton label="הקמה" />
          </FormCard>
          <CancelLink href="/customers" />
        </Section>
      )}

      {adding === 'site' && (
        <Section title="הוספת סניף" description="סניף נוסף ללקוח קיים.">
          <FormCard title="סניף חדש" action={create}>
            <HiddenField name="back" value={newHref('site', params.customer_id)} />
            <SelectField
              name="customer_id"
              label="לקוח"
              required
              defaultValue={params.customer_id ?? ''}
              options={[
                { value: '', label: 'בחרו לקוח' },
                ...customers.map((customer) => ({ value: customer.id, label: customer.name })),
              ]}
            />
            <TextField name="name" label="שם הסניף" required />
            <TextField name="address" label="כתובת" required />
            <ServiceAreaField name="service_area" areas={areas} />
            <SubmitButton label="הוספת הסניף" />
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
    </>
  );
}
