import { getSite, listSiteCharges } from '@argaman/api-client';
import type { ChargeSummary, SiteCharges } from '@argaman/api-client';
import { balanceDisplay } from '@argaman/client-core';
import { CHARGE_STATUSES } from '@argaman/shared-types';
import type { ChargeStatus } from '@argaman/shared-types';

import {
  Card,
  DataTable,
  ErrorPanel,
  FilterTabs,
  PageHeader,
  RowLink,
  Section,
  Stat,
  StatusBadge,
} from '@/components/ui';
import type { Column, FilterOption } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstant, formatMoney, orDash } from '@/lib/format';
import { CHARGE_STATUS_LABELS, CHARGE_TYPE_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * Everything one site has been charged, and what it still owes.
 *
 * The balance is the site's whole balance and not the total of this page: it
 * is every unpaid charge including VAT, less every credit note, regardless of
 * the filter or the page. Saying so on the screen matters, because a filtered
 * list beside a full balance is exactly the kind of pairing somebody adds up
 * by hand and then disbelieves.
 */

const PAGE_SIZE = 50;

function isChargeStatus(value: string | undefined): value is ChargeStatus {
  return value !== undefined && (CHARGE_STATUSES as readonly string[]).includes(value);
}

function chargesHref(
  siteId: string,
  params: { status?: ChargeStatus | undefined; cursor?: string | undefined },
): string {
  const query = new URLSearchParams();
  if (params.status !== undefined) query.set('status', params.status);
  if (params.cursor !== undefined) query.set('cursor', params.cursor);
  const text = query.toString();
  return text === '' ? `/finance/sites/${siteId}` : `/finance/sites/${siteId}?${text}`;
}

export default async function SiteChargesPage({
  params,
  searchParams,
}: {
  params: Promise<{ siteId: string }>;
  searchParams: Promise<{ status?: string; cursor?: string }>;
}) {
  const { siteId } = await params;
  const query = await searchParams;
  const status = isChargeStatus(query.status) ? query.status : undefined;
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="חיובים" backHref="/finance" backLabel="חזרה לכספים" />
        <Card>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            נתוני חיובים ותשלומים פתוחים להנהלה בלבד.
          </p>
        </Card>
      </>
    );
  }

  const client = serverApiClient();
  let charges: SiteCharges;
  let siteName = '';

  try {
    const [page, site] = await Promise.all([
      listSiteCharges(client, siteId, {
        status,
        cursor: query.cursor ?? null,
        limit: PAGE_SIZE,
      }),
      getSite(client, siteId).catch(() => null),
    ]);
    charges = page;
    siteName = site === null ? '' : `${site.customer_name} · ${site.name}`;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<ChargeSummary>[] = [
    {
      header: 'סוג',
      cell: (charge) => (
        <RowLink
          href={`/finance/sites/${siteId}/${charge.id}`}
          label={labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}
        />
      ),
    },
    { header: 'תיאור', cell: (charge) => orDash(charge.description) },
    {
      header: 'תקופה',
      cell: (charge) =>
        charge.billing_period_start === null
          ? '—'
          : `${formatDate(charge.billing_period_start)} – ${formatDate(charge.billing_period_end)}`,
    },
    { header: 'לפני מע״מ', cell: (charge) => formatMoney(charge.amount), numeric: true },
    { header: 'מע״מ', cell: (charge) => formatMoney(charge.vat_amount), numeric: true },
    { header: 'סה״כ', cell: (charge) => formatMoney(charge.total), numeric: true },
    {
      header: 'סטטוס',
      cell: (charge) => (
        <StatusBadge status={charge.status} label={CHARGE_STATUS_LABELS[charge.status]} />
      ),
    },
    { header: 'שולם', cell: (charge) => formatInstant(charge.paid_at) },
  ];

  const balance = balanceDisplay(charges.outstanding_balance, {
    owed: 'יתרה פתוחה של הסניף',
    credit: 'יתרת זכות של הסניף',
  });

  const tabs: FilterOption[] = [
    { href: chargesHref(siteId, {}), label: 'הכול', active: status === undefined },
    ...CHARGE_STATUSES.map((value) => ({
      href: chargesHref(siteId, { status: value }),
      label: CHARGE_STATUS_LABELS[value],
      active: status === value,
    })),
  ];

  return (
    <>
      <PageHeader
        title={siteName === '' ? 'חיובים' : `חיובים · ${siteName}`}
        backHref="/finance"
        backLabel="חזרה לכספים"
        actions={<RowLink href={`/customers/${siteId}`} label="כרטיס הסניף" />}
      />

      {/* A balance below zero is a credit the site holds: named so, without the sign. */}
      <Stat
        label={balance.label}
        value={formatMoney(balance.amount)}
        hint={
          balance.inCredit
            ? 'הזיכויים של הסניף עולים על החיובים שלא שולמו, כולל מע״מ — זו יתרה לזכות הלקוח, לא חוב'
            : 'כל החיובים שלא שולמו כולל מע״מ, בניכוי הזיכויים — ולא רק מה שמוצג בעמוד הזה'
        }
      />

      <Section title="החיובים">
        <FilterTabs options={tabs} />

        <DataTable
          columns={columns}
          rows={charges.items}
          rowKey={(charge) => charge.id}
          empty="אין חיובים שעונים על הסינון הזה."
        />

        {(charges.next_cursor !== null || query.cursor !== undefined) && (
          <FilterTabs
            options={[
              ...(query.cursor !== undefined
                ? [{ href: chargesHref(siteId, { status }), label: 'חזרה לחדשים', active: false }]
                : []),
              ...(charges.next_cursor !== null
                ? [
                    {
                      href: chargesHref(siteId, { status, cursor: charges.next_cursor }),
                      label: 'לחיובים ישנים יותר',
                      active: false,
                    },
                  ]
                : []),
            ]}
          />
        )}
      </Section>
    </>
  );
}
