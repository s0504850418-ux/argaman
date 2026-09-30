import { listSiteCharges } from '@argaman/api-client';
import type { ChargeSummary, SiteCharges } from '@argaman/api-client';
import {
  ACCOUNT_OWNER_ONLY,
  balanceDisplay,
  chargePeriod,
  isAccountOwner,
  unpaidCount,
} from '@argaman/client-core';
import { CHARGE_STATUSES } from '@argaman/shared-types';
import type { ChargeStatus } from '@argaman/shared-types';

import {
  CardGrid,
  DataTable,
  ErrorPanel,
  FilterTabs,
  Note,
  PageHeader,
  RowLink,
  Section,
  Stat,
  StatusBadge,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstant, formatMoney, orDash } from '@/lib/format';
import { CHARGE_STATUS_LABELS, CHARGE_TYPE_LABELS } from '@/lib/labels';
import { currentCustomer } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * One site's charges, newest first.
 *
 * A charge is issued from something that happened — a month of the plan, an
 * approved overage, an emergency, quoted work — and each carries the terms as
 * they stood when it was issued. A plan that changes afterwards never rewrites
 * an invoice that was already sent, which is why the period and the amount on
 * an old charge stay as they are.
 */

function isChargeStatus(value: string | undefined): value is ChargeStatus {
  return value !== undefined && (CHARGE_STATUSES as readonly string[]).includes(value);
}

export default async function PortalSiteChargesPage({
  params,
  searchParams,
}: {
  params: Promise<{ siteId: string }>;
  searchParams: Promise<{ status?: string }>;
}) {
  const { siteId } = await params;
  const query = await searchParams;
  const status = isChargeStatus(query.status) ? query.status : undefined;
  const customer = await currentCustomer();

  if (!isAccountOwner(customer)) {
    return (
      <>
        <PageHeader title="חיובי הסניף" backHref="/portal/finance" backLabel="חזרה ליתרות" />
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </>
    );
  }

  let charges: SiteCharges;
  try {
    charges = await listSiteCharges(serverApiClient(), siteId, {
      limit: 50,
      ...(status === undefined ? {} : { status }),
    });
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const base = `/portal/finance/${siteId}`;
  // The one quick pair (round 2c principle 6): what is still owed against
  // everything. A `?status=paid` link from elsewhere is still honoured.
  const tabs: FilterOption[] = [
    { href: `${base}?status=unpaid`, label: 'לא שולם', active: status === 'unpaid' },
    { href: base, label: 'הכול', active: status === undefined },
  ];

  const columns: readonly Column<ChargeSummary>[] = [
    {
      header: 'סוג',
      cell: (charge) => (
        <RowLink href={`${base}/${charge.id}`} label={CHARGE_TYPE_LABELS[charge.charge_type]} />
      ),
    },
    { header: 'תקופה', cell: (charge) => orDash(chargePeriod(charge)) },
    { header: 'סכום כולל מע״מ', cell: (charge) => formatMoney(charge.total), numeric: true },
    { header: 'הונפק', cell: (charge) => formatInstant(charge.created_at) },
    // The date alone — the customer is never tagged late here (owner ruling,
    // round 2d part 3, item ד).
    {
      header: 'מועד לתשלום',
      cell: (charge) => (charge.due_date == null ? '—' : formatDate(charge.due_date)),
    },
    {
      header: 'סטטוס',
      cell: (charge) => (
        <StatusBadge status={charge.status} label={CHARGE_STATUS_LABELS[charge.status]} />
      ),
    },
  ];

  return (
    <>
      <PageHeader title="חיובי הסניף" backHref="/portal/finance" backLabel="חזרה ליתרות" />

      <CardGrid>
        <Stat
          label={balanceDisplay(charges.outstanding_balance).label}
          value={formatMoney(balanceDisplay(charges.outstanding_balance).amount)}
          hint="כולל מע״מ, בקיזוז זיכויים"
        />
        <Stat label="חיובים פתוחים בעמוד" value={String(unpaidCount(charges.items))} />
      </CardGrid>

      <Section>
        <FilterTabs options={tabs} />
        <DataTable
          columns={columns}
          rows={charges.items}
          rowKey={(charge) => charge.id}
          empty="אין חיובים להצגה."
        />
      </Section>

      {charges.next_cursor !== null && (
        <Section>
          <Note>מוצגים החיובים האחרונים. לרשימה מלאה פנו למשרד.</Note>
        </Section>
      )}
    </>
  );
}
