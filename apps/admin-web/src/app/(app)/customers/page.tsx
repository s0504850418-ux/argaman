import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { createSite, listCustomers, listServiceAreas, listSites } from '@argaman/api-client';
import type { CustomerSummary, SiteSummary } from '@argaman/api-client';
import { SITE_STATUSES } from '@argaman/shared-types';
import type { SiteStatus } from '@argaman/shared-types';

import {
  DataTable,
  ErrorPanel,
  FilterTabs,
  FormCard,
  FormError,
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
import { orDash } from '@/lib/format';
import { optionalTextField, runAction, serviceAreaField, textField, withError } from '@/lib/forms';
import { STATUS_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * Customers, seen through their sites.
 *
 * The work is organised by site: a plan, a schedule, a balance and a
 * technician all belong to a branch rather than to the company that owns it.
 * Every site row carries its customer's name, and the name opens the customer
 * card, which groups that customer's sites (owner decision, 2026-09-23).
 *
 * Adding a customer who never was a lead happens here too, through the same
 * set-up conversion performs (`POST /sites`), for management and the office —
 * the matrix's `sites` (C) row, which is what it always was.
 */

const PAGE_SIZE = 100;

function isSiteStatus(value: string | undefined): value is SiteStatus {
  return value !== undefined && (SITE_STATUSES as readonly string[]).includes(value);
}

function customersHref(status: SiteStatus | undefined, cursor?: string): string {
  const query = new URLSearchParams();
  if (status !== undefined) query.set('status', status);
  if (cursor !== undefined) query.set('cursor', cursor);
  const text = query.toString();
  return text === '' ? '/customers' : `/customers?${text}`;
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

  if (failure !== null) redirect(withError('/customers', failure));
  redirect(`/customers/${siteId}?created=1`);
}

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; cursor?: string; error?: string }>;
}) {
  const params = await searchParams;
  const status = isSiteStatus(params.status) ? params.status : undefined;
  const actor = await currentActor();
  const mayCreate = hasRole(actor, ['owner_admin', 'office_staff']);

  let sites: SiteSummary[];
  let nextCursor: string | null;
  let customers: CustomerSummary[] = [];
  let areas: string[] = [];

  try {
    const client = serverApiClient();
    const [page, customerPage, areaList] = await Promise.all([
      listSites(client, { status, cursor: params.cursor ?? null, limit: PAGE_SIZE }),
      mayCreate ? listCustomers(client, { limit: 200 }).catch(() => null) : Promise.resolve(null),
      mayCreate ? listServiceAreas(client).catch(() => []) : Promise.resolve([]),
    ]);
    sites = page.items;
    nextCursor = page.meta.next_cursor ?? null;
    customers = customerPage?.items ?? [];
    areas = areaList;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<SiteSummary>[] = [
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

  const tabs: FilterOption[] = [
    { href: customersHref(undefined), label: 'הכול', active: status === undefined },
    ...SITE_STATUSES.map((value) => ({
      href: customersHref(value),
      label: labelFor(STATUS_LABELS, value),
      active: status === value,
    })),
  ];

  return (
    <>
      <PageHeader
        title="לקוחות"
        description="כל הסניפים בתחום האחריות, לפי שם הסניף. שם הלקוח פותח את כרטיס הלקוח עם כל הסניפים שלו."
      />

      <FormError code={params.error} />

      <FilterTabs options={tabs} />

      <DataTable
        columns={columns}
        rows={sites}
        rowKey={(site) => site.id}
        empty="אין סניפים שעונים על הסינון הזה."
      />

      {(nextCursor !== null || params.cursor !== undefined) && (
        <FilterTabs
          options={[
            ...(params.cursor !== undefined
              ? [{ href: customersHref(status), label: 'חזרה לתחילת הרשימה', active: false }]
              : []),
            ...(nextCursor !== null
              ? [{ href: customersHref(status, nextCursor), label: 'לסניפים הבאים', active: false }]
              : []),
          ]}
        />
      )}

      {mayCreate && (
        <Section
          title="הוספת לקוח וסניף"
          description="לקוח שלא הגיע דרך ליד. בוחרים לקוח קיים או מזינים שם לקוח חדש, ומוסיפים את הסניף הראשון שלו. אותה הקמה בדיוק כמו בהמרת ליד."
        >
          <FormCard title="לקוח וסניף חדשים" action={create}>
            <SelectField
              name="customer_id"
              label="לקוח קיים"
              options={[
                { value: '', label: 'לקוח חדש — לפי השם שלמטה' },
                ...customers.map((customer) => ({ value: customer.id, label: customer.name })),
              ]}
            />
            <TextField name="customer_name" label="שם הלקוח (ללקוח חדש)" />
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
        </Section>
      )}
    </>
  );
}
