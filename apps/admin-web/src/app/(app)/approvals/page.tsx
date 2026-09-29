import { listOverages, listSites } from '@argaman/api-client';
import type { OverageSummary, SiteSummary } from '@argaman/api-client';
import { OVERAGE_STATUSES } from '@argaman/shared-types';
import type { OverageStatus } from '@argaman/shared-types';

import {
  Badge,
  DataTable,
  ErrorPanel,
  FilterTabs,
  PageHeader,
  RowLink,
  StatusBadge,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatInstant, formatMinutes, formatMoney, orDash } from '@/lib/format';
import { OVERAGE_STATUS_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The overage queue: extra time on a job, and who has agreed to pay for it.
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

  const siteNames = new Map(sites.map((site) => [site.id, site.name]));

  const columns: readonly Column<OverageSummary>[] = [
    {
      header: 'סניף',
      cell: (overage) => (
        <RowLink
          href={`/approvals/${overage.id}`}
          label={siteNames.get(overage.site_id) ?? 'פתיחת החריגה'}
        />
      ),
    },
    {
      header: 'זמן נוסף',
      cell: (overage) => formatMinutes(overage.estimated_extra_minutes),
      numeric: true,
    },
    {
      header: 'עלות מוערכת',
      cell: (overage) => formatMoney(overage.estimated_extra_cost),
      numeric: true,
    },
    {
      header: 'סטטוס',
      cell: (overage) => (
        <StatusBadge status={overage.status} label={OVERAGE_STATUS_LABELS[overage.status]} />
      ),
    },
    {
      header: 'סימונים',
      cell: (overage) => (
        <>
          {overage.tolerance_applied && <Badge label="בתוך הסבילות" tone="neutral" />}{' '}
          {overage.emergency_proceed && <Badge label="המשך חירום" tone="warning" />}
          {!overage.tolerance_applied && !overage.emergency_proceed && '—'}
        </>
      ),
    },
    {
      header: 'אושר על ידי',
      cell: (overage) => {
        const name = overage.decided_by_name ?? null;
        if (name === null) return '—';
        const decider = overage.decided_by_customer === true ? `${name} (הלקוח, בפורטל)` : name;
        const reviewer = overage.management_reviewed_by_name ?? null;
        return reviewer === null ? decider : `${decider} · נבדק: ${reviewer}`;
      },
    },
    { header: 'הסיבה', cell: (overage) => orDash(overage.reason) },
    { header: 'דווחה', cell: (overage) => formatInstant(overage.created_at) },
  ];

  const tabs: FilterOption[] = [
    {
      href: approvalsHref({}),
      label: 'הכול',
      active: status === undefined && !pendingOnly,
    },
    { href: approvalsHref({ pendingOnly: true }), label: 'ממתינות', active: pendingOnly },
    ...OVERAGE_STATUSES.map((value) => ({
      href: approvalsHref({ status: value }),
      label: OVERAGE_STATUS_LABELS[value],
      active: status === value,
    })),
  ];

  return (
    <>
      <PageHeader
        title="אישורי זמן נוסף"
        description="בקשה לזמן נוסף אינה הופכת לחיוב מעצמה: היא זקוקה להחלטת לקוח ולסקירת הנהלה."
      />

      <FilterTabs options={tabs} />

      <DataTable
        columns={columns}
        rows={overages}
        rowKey={(overage) => overage.id}
        empty="אין חריגות שעונות על הסינון הזה."
      />

      {(nextCursor !== null || params.cursor !== undefined) && (
        <FilterTabs
          options={[
            ...(params.cursor !== undefined
              ? [
                  {
                    href: approvalsHref({ status, pendingOnly }),
                    label: 'חזרה לחדשות',
                    active: false,
                  },
                ]
              : []),
            ...(nextCursor !== null
              ? [
                  {
                    href: approvalsHref({ status, pendingOnly, cursor: nextCursor }),
                    label: 'לחריגות ישנות יותר',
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
