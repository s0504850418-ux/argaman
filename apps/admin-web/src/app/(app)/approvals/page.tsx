import { listOverages, listSites } from '@argaman/api-client';
import type { OverageSummary, SiteSummary } from '@argaman/api-client';
import { businessSiteTitle } from '@argaman/client-core';
import { OVERAGE_STATUSES } from '@argaman/shared-types';
import type { OverageStatus } from '@argaman/shared-types';

import {
  DataTable,
  ErrorPanel,
  FilterTabs,
  PageHeader,
  RowLink,
  SelectField,
  StatusBadge,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { FilterPanel } from '@/components/entity-ui';
import { serverApiClient } from '@/lib/api';
import { formatMinutes, formatMoney } from '@/lib/format';
import { OVERAGE_STATUS_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The queue of requests for extra time, in the round-2c list language: the
 * quick pair "ממתינות / הכול", one filter panel with the status closed, and
 * rows that carry what identifies and selects (principle 8) — the business
 * and site, the two figures, and one status tag. Everything else waits on
 * the request's own page.
 *
 * The cost is the technician's estimate and is never recomputed. No hourly
 * rate exists anywhere in the schema, and the figure the customer approved is
 * the figure that has to appear everywhere afterwards — including on the
 * charge, months later.
 */

const PAGE_SIZE = 100;

function isOverageStatus(value: string | undefined): value is OverageStatus {
  return value !== undefined && (OVERAGE_STATUSES as readonly string[]).includes(value);
}

function approvalsHref(params: {
  status?: OverageStatus | undefined;
  pendingOnly?: boolean;
  cursor?: string | undefined;
}): string {
  const query = new URLSearchParams();
  if (params.status !== undefined) query.set('status', params.status);
  // Sent only when true: the server coerces, and any non-empty string is true.
  if (params.pendingOnly === true) query.set('waiting', '1');
  if (params.cursor !== undefined) query.set('cursor', params.cursor);
  const text = query.toString();
  return text === '' ? '/approvals' : `/approvals?${text}`;
}

export default async function ApprovalsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; waiting?: string; cursor?: string }>;
}) {
  const params = await searchParams;
  const status = isOverageStatus(params.status) ? params.status : undefined;
  const pendingOnly = params.waiting === '1';
  const client = serverApiClient();

  let overages: OverageSummary[];
  let nextCursor: string | null;
  let sites: SiteSummary[] = [];

  try {
    const [page, sitePage] = await Promise.all([
      listOverages(client, {
        status,
        pending_only: pendingOnly ? true : undefined,
        cursor: params.cursor ?? null,
        limit: PAGE_SIZE,
      }),
      listSites(client, { limit: 200 }).catch(() => null),
    ]);
    overages = page.items;
    nextCursor = page.meta.next_cursor ?? null;
    sites = sitePage?.items ?? [];
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const siteById = new Map(sites.map((site) => [site.id, site]));

  const columns: readonly Column<OverageSummary>[] = [
    {
      header: 'הבקשה',
      cell: (overage) => {
        const site = siteById.get(overage.site_id);
        return (
          <RowLink
            href={`/approvals/${overage.id}`}
            label={
              site === undefined ? 'פתיחת הבקשה' : businessSiteTitle(site.customer_name, site.name)
            }
          />
        );
      },
    },
    {
      header: 'זמן ועלות',
      cell: (overage) =>
        `${formatMinutes(overage.estimated_extra_minutes)} · ${formatMoney(overage.estimated_extra_cost)}`,
      numeric: true,
    },
    {
      header: 'סטטוס',
      cell: (overage) => (
        <StatusBadge status={overage.status} label={OVERAGE_STATUS_LABELS[overage.status]} />
      ),
    },
  ];

  const tabs: FilterOption[] = [
    {
      href: approvalsHref({ pendingOnly: true }),
      label: 'ממתינות',
      active: pendingOnly && status === undefined,
    },
    { href: approvalsHref({}), label: 'הכול', active: !pendingOnly && status === undefined },
  ];

  return (
    <>
      <PageHeader
        title="אישורי זמן נוסף"
        description="בקשה לזמן נוסף מחויבת רק אחרי החלטת לקוח וסקירת הנהלה."
      />

      <FilterTabs options={tabs} />

      <div className="mb-4">
        <FilterPanel
          action="/approvals"
          activeCount={status !== undefined ? 1 : 0}
          clearHref={approvalsHref({ pendingOnly })}
          {...(pendingOnly ? { hidden: { waiting: '1' } } : {})}
        >
          <div className="max-w-md">
            <SelectField
              name="status"
              label="סטטוס"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: 'הכול' },
                ...OVERAGE_STATUSES.map((value) => ({
                  value,
                  label: OVERAGE_STATUS_LABELS[value],
                })),
              ]}
            />
          </div>
        </FilterPanel>
      </div>

      <DataTable
        columns={columns}
        rows={overages}
        rowKey={(overage) => overage.id}
        empty="אין בקשות שעונות על הסינון הזה."
      />

      {(nextCursor !== null || params.cursor !== undefined) && (
        <p className="mt-4 flex flex-wrap gap-4 text-sm">
          {params.cursor !== undefined && (
            <RowLink href={approvalsHref({ status, pendingOnly })} label="חזרה לחדשות" />
          )}
          {nextCursor !== null && (
            <RowLink
              href={approvalsHref({ status, pendingOnly, cursor: nextCursor })}
              label="לבקשות ישנות יותר"
            />
          )}
        </p>
      )}
    </>
  );
}
