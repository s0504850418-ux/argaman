import { getSite, getSitePlan, listSiteCharges } from '@argaman/api-client';
import type { ChargeSummary, SiteCharges, SitePlanHistory } from '@argaman/api-client';
import { businessDate, toBusinessLocal } from '@argaman/business-rules';
import { balanceDisplay, isChargeOverdue } from '@argaman/client-core';
import {
  CHARGE_STATUSES,
  CHARGE_TYPES,
  PLAN_TYPE_LABELS,
  paymentMethodLabel,
} from '@argaman/shared-types';
import type { ChargeStatus, ChargeType } from '@argaman/shared-types';

import { FilterPanel, GroupHeading, NavRow, NavRows } from '@/components/entity-ui';
import {
  Badge,
  Card,
  CardGrid,
  EmptyState,
  ErrorPanel,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  Stat,
  StatusBadge,
} from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstant, formatMoney, formatMonth, orDash } from '@/lib/format';
import { CHARGE_STATUS_LABELS, CHARGE_TYPE_LABELS, labelFor } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * One site's money: what it owes, what it was charged, what it paid.
 *
 * The balance is the site's whole balance and not the total of this page: it
 * is every unpaid charge including VAT, less every credit note, regardless of
 * the filter or the page. Saying so on the screen matters, because a filtered
 * list beside a full balance is exactly the kind of pairing somebody adds up
 * by hand and then disbelieves.
 *
 * Round 2c: facts on top (the balance, the plan's monthly price), the charges
 * as one line per charge grouped by month, the type and the status behind the
 * one "סינון" panel, and the receipts — the charges that were paid, with when
 * and by what means — as a view of their own. Credits appear on each charge's
 * own page; no endpoint lists a site's credit notes on their own.
 */

const PAGE_SIZE = 50;

function isChargeStatus(value: string | undefined): value is ChargeStatus {
  return value !== undefined && (CHARGE_STATUSES as readonly string[]).includes(value);
}

function isChargeType(value: string | undefined): value is ChargeType {
  return value !== undefined && (CHARGE_TYPES as readonly string[]).includes(value);
}

function chargesHref(
  siteId: string,
  params: {
    view?: string | undefined;
    status?: ChargeStatus | undefined;
    type?: ChargeType | undefined;
    cursor?: string | undefined;
  },
): string {
  const query = new URLSearchParams();
  if (params.view !== undefined) query.set('view', params.view);
  if (params.status !== undefined) query.set('status', params.status);
  if (params.type !== undefined) query.set('type', params.type);
  if (params.cursor !== undefined) query.set('cursor', params.cursor);
  const text = query.toString();
  return text === '' ? `/finance/sites/${siteId}` : `/finance/sites/${siteId}?${text}`;
}

/**
 * The month a charge belongs to, for the month headings: a plan charge names
 * its billing month; anything else is the business month it was issued in.
 * A grouping of what is already on the page — no amount is computed here.
 */
function chargeMonthLabel(charge: ChargeSummary): string {
  if (charge.billing_period_start !== null) return formatMonth(charge.billing_period_start);
  const local = toBusinessLocal(new Date(charge.created_at));
  return formatMonth(`${String(local.year)}-${String(local.month).padStart(2, '0')}-01`);
}

export default async function SiteChargesPage({
  params,
  searchParams,
}: {
  params: Promise<{ siteId: string }>;
  searchParams: Promise<{ status?: string; type?: string; cursor?: string; view?: string }>;
}) {
  const { siteId } = await params;
  const query = await searchParams;
  const receipts = query.view === 'receipts';
  const status = receipts ? 'paid' : isChargeStatus(query.status) ? query.status : undefined;
  const type = isChargeType(query.type) ? query.type : undefined;
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="חיובים" backHref="/finance" backLabel="חזרה לכספים" />
        <Card>
          <p className="text-sm text-muted">נתוני חיובים ותשלומים פתוחים להנהלה בלבד.</p>
        </Card>
      </>
    );
  }

  const client = serverApiClient();
  let charges: SiteCharges;
  let siteName = '';
  let plan: SitePlanHistory | null;

  try {
    const [page, site, planRead] = await Promise.all([
      listSiteCharges(client, siteId, {
        status,
        cursor: query.cursor ?? null,
        limit: PAGE_SIZE,
      }),
      getSite(client, siteId).catch(() => null),
      // The plan is a fact beside the money, not the money itself: a failure
      // to read it costs the one fact, never the page.
      getSitePlan(client, siteId).catch(() => null),
    ]);
    charges = page;
    siteName = site === null ? '' : `${site.customer_name} · ${site.name}`;
    plan = planRead;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  // The type narrows the page shown: the charges endpoint filters by status
  // alone, so the type is applied to the fetched rows and the paging keeps
  // walking the full ledger.
  const shown =
    type === undefined ? charges.items : charges.items.filter((c) => c.charge_type === type);

  const balance = balanceDisplay(charges.outstanding_balance, {
    owed: 'יתרה פתוחה של הסניף',
    credit: 'יתרת זכות של הסניף',
  });

  // The whole list is in hand only when it fits one unfiltered page.
  const completeCount =
    query.cursor === undefined && charges.next_cursor === null && type === undefined
      ? charges.items.length
      : null;

  const here = chargesHref(siteId, {
    view: receipts ? 'receipts' : undefined,
    status: receipts ? undefined : status,
    type,
  });

  // Months, in the order the (newest-first) rows arrive.
  const byMonth = new Map<string, ChargeSummary[]>();
  for (const charge of shown) {
    const label = chargeMonthLabel(charge);
    const bucket = byMonth.get(label) ?? [];
    bucket.push(charge);
    byMonth.set(label, bucket);
  }

  const chargeLine = (charge: ChargeSummary) => (
    <div
      key={charge.id}
      className="flex min-h-[44px] items-center justify-between gap-3 rounded-md border border-line bg-white px-3.5 py-1.5"
    >
      <span className="min-w-0">
        <RowLink
          href={`/finance/sites/${siteId}/${charge.id}`}
          label={labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}
        />
        {receipts ? (
          <span className="block text-xs text-placeholder">
            {`שולם ${formatInstant(charge.paid_at)} · ${paymentMethodLabel(charge.payment_method)}`}
          </span>
        ) : (
          <span className="block text-xs text-placeholder">{orDash(charge.description)}</span>
        )}
      </span>
      <span className="flex shrink-0 items-center gap-2">
        {/* Round 2d part 3, item ד: staff sees lateness, not only unpaid. */}
        {isChargeOverdue(charge, businessDate(new Date())) && (
          <Badge label="באיחור" tone="danger" />
        )}
        <StatusBadge status={charge.status} label={CHARGE_STATUS_LABELS[charge.status]} />
        <span className="text-sm font-semibold tabular-nums">{formatMoney(charge.total)}</span>
      </span>
    </div>
  );

  return (
    <>
      <PageHeader
        title={
          siteName === ''
            ? receipts
              ? 'תקבולים'
              : 'כספי הסניף'
            : `${receipts ? 'תקבולים' : 'כספי הסניף'} · ${siteName}`
        }
        backHref={receipts ? chargesHref(siteId, {}) : '/finance'}
        backLabel={receipts ? 'חזרה לכספי הסניף' : 'חזרה לכספים'}
        actions={<RowLink href={`/customers/${siteId}`} label="כרטיס הסניף" />}
      />

      {/* A balance below zero is a credit the site holds: named so, without the sign. */}
      <CardGrid>
        <Stat
          label={balance.label}
          value={formatMoney(balance.amount)}
          hint={
            balance.inCredit
              ? 'הזיכויים של הסניף עולים על החיובים שלא שולמו, כולל מע״מ — זו יתרה לזכות הלקוח, לא חוב'
              : 'כל החיובים שלא שולמו כולל מע״מ, בניכוי הזיכויים — ולא רק מה שמוצג בעמוד הזה'
          }
        />
        {plan?.current != null && (
          <Stat
            label="חיוב חודשי לפי המסלול"
            value={formatMoney(plan.current.monthly_price)}
            hint={`מסלול ${labelFor(PLAN_TYPE_LABELS, plan.current.plan_type)} · לפני מע״מ`}
          />
        )}
        {/* The server's own figure (round 2d part 3, item ג): the run's
            conditions, not a local derivation. */}
        {plan?.next_billing_date != null && (
          <Stat
            label="מועד החיוב הבא"
            value={formatDate(plan.next_billing_date)}
            hint={
              plan.first_prorated_period != null
                ? `חיוב יחסי על ${formatDate(plan.first_prorated_period.start)} – ${formatDate(plan.first_prorated_period.end)}, ולצידו החודש המלא הבא`
                : 'לפי תנאי הרצת החיובים — מסלול בתוקף באחד לחודש, מחיר לחיוב, סניף פעיל'
            }
          />
        )}
      </CardGrid>

      {!receipts && (
        <Section>
          <NavRows>
            <NavRow
              href={chargesHref(siteId, { view: 'receipts' })}
              title="תקבולים"
              explanation="החיובים ששולמו — מתי, כמה ובאיזה אמצעי."
            />
            <NavRow
              href={`/plans/${siteId}`}
              title="צפי חיובים"
              explanation="המסלול בתוקף והגרסה הבאה — מה שהרצת החיובים תנפיק."
            />
          </NavRows>
        </Section>
      )}

      <Section
        title={
          receipts
            ? completeCount === null
              ? 'תקבולים'
              : `תקבולים · ${String(completeCount)}`
            : completeCount === null
              ? 'חיובים'
              : `חיובים · ${String(completeCount)}`
        }
      >
        {!receipts && (
          <div className="mb-3">
            <FilterPanel
              action={`/finance/sites/${siteId}`}
              activeCount={[status, type].filter((value) => value !== undefined).length}
              clearHref={chargesHref(siteId, {})}
            >
              <SelectField
                name="type"
                label="סוג חיוב"
                defaultValue={type ?? ''}
                options={[
                  { value: '', label: 'כל הסוגים' },
                  ...CHARGE_TYPES.map((value) => ({
                    value,
                    label: CHARGE_TYPE_LABELS[value],
                  })),
                ]}
              />
              <SelectField
                name="status"
                label="שולם / לא שולם"
                defaultValue={status ?? ''}
                options={[
                  { value: '', label: 'הכול' },
                  ...CHARGE_STATUSES.map((value) => ({
                    value,
                    label: CHARGE_STATUS_LABELS[value],
                  })),
                ]}
              />
            </FilterPanel>
          </div>
        )}

        {shown.length === 0 ? (
          <EmptyState
            label={
              receipts
                ? 'טרם התקבל תשלום מהסניף הזה.'
                : status === undefined && type === undefined
                  ? plan?.next_billing_date != null
                    ? `טרם הונפק חיוב לסניף הזה. החיוב הראשון: ${formatDate(plan.next_billing_date)}`
                    : 'טרם הונפק חיוב לסניף הזה.'
                  : 'אין חיובים שעונים על הסינון הזה.'
            }
          />
        ) : (
          <div className="space-y-2">
            {[...byMonth.entries()].map(([month, rows]) => (
              <div key={month}>
                <GroupHeading title={month} level="site" />
                <div className="mt-1 space-y-2">{rows.map(chargeLine)}</div>
              </div>
            ))}
          </div>
        )}

        {(charges.next_cursor !== null || query.cursor !== undefined) && (
          <div className="mt-3 flex flex-wrap gap-4 text-sm">
            {query.cursor !== undefined && <RowLink href={here} label="חזרה לחדשים" />}
            {charges.next_cursor !== null && (
              <RowLink
                href={chargesHref(siteId, {
                  view: receipts ? 'receipts' : undefined,
                  status: receipts ? undefined : status,
                  type,
                  cursor: charges.next_cursor,
                })}
                label={receipts ? 'לתקבולים ישנים יותר' : 'לחיובים ישנים יותר'}
              />
            )}
          </div>
        )}
      </Section>
    </>
  );
}
