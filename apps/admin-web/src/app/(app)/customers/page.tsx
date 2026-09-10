import { listSites } from '@argaman/api-client';
import type { SiteSummary } from '@argaman/api-client';
import { SITE_STATUSES } from '@argaman/shared-types';
import type { SiteStatus } from '@argaman/shared-types';

import {
  DataTable,
  ErrorPanel,
  FilterTabs,
  PageHeader,
  RowLink,
  StatusBadge,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { orDash } from '@/lib/format';
import { STATUS_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * Customers, seen through their sites.
 *
 * There is no customer endpoint and there is no customer screen, because the
 * work is organised by site: a plan, a schedule, a balance and a technician
 * all belong to a branch rather than to the company that owns it. Every site
 * row carries its customer's name, so a list of sites grouped by customer name
 * is the same information without an entity nothing else in the system uses.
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

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; cursor?: string }>;
}) {
  const params = await searchParams;
  const status = isSiteStatus(params.status) ? params.status : undefined;

  let sites: SiteSummary[];
  let nextCursor: string | null;

  try {
    const page = await listSites(serverApiClient(), {
      status,
      cursor: params.cursor ?? null,
      limit: PAGE_SIZE,
    });
    sites = page.items;
    nextCursor = page.meta.next_cursor ?? null;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<SiteSummary>[] = [
    { header: 'לקוח', cell: (site) => site.customer_name },
    {
      header: 'אתר',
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
        title="לקוחות ואתרים"
        description="כל האתרים בתחום האחריות, לפי שם האתר. הלקוח שאליו שייך כל אתר מופיע בעמודה הראשונה."
      />

      <FilterTabs options={tabs} />

      <DataTable
        columns={columns}
        rows={sites}
        rowKey={(site) => site.id}
        empty="אין אתרים שעונים על הסינון הזה."
      />

      {(nextCursor !== null || params.cursor !== undefined) && (
        <FilterTabs
          options={[
            ...(params.cursor !== undefined
              ? [{ href: customersHref(status), label: 'חזרה לתחילת הרשימה', active: false }]
              : []),
            ...(nextCursor !== null
              ? [{ href: customersHref(status, nextCursor), label: 'לאתרים הבאים', active: false }]
              : []),
          ]}
        />
      )}
    </>
  );
}
