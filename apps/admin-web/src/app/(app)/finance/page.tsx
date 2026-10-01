import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import {
  getFinancialDashboard,
  listAllCharges,
  listSites,
  previewBilling,
  runBilling,
} from '@argaman/api-client';
import type { CrossChargeSummary, FinancialDashboard, SiteSummary } from '@argaman/api-client';
import { businessDate } from '@argaman/business-rules';
import { balanceDisplay, groupRowsBySite, isChargeOverdue } from '@argaman/client-core';
import { CHARGE_TYPES, paymentMethodLabel } from '@argaman/shared-types';
import type { ChargeType } from '@argaman/shared-types';

import { CustomerSiteFormField } from '@/components/customer-site-field';
import { FilterPanel, GroupHeading, NavRow, NavRows } from '@/components/entity-ui';
import {
  Badge,
  CancelLink,
  Card,
  CardGrid,
  DataTable,
  DateField,
  EmptyState,
  ErrorPanel,
  FormCard,
  FormError,
  FormSuccess,
  LinkButton,
  PageHeader,
  RowLink,
  Section,
  SelectField,
  Stat,
  StatusBadge,
  SubmitButton,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstant, formatMoney, formatMonth } from '@/lib/format';
import { customerSiteField, optionalTextField, runAction, withDone, withError } from '@/lib/forms';
import {
  CHARGE_STATUS_LABELS,
  CHARGE_TYPE_LABELS,
  SOS_BILLING_EXPLANATION,
  labelFor,
} from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * The money screen: what is owed, what was billed, what was spent.
 *
 * Every figure here is one the documents define, and there are no others. No
 * margin, no revenue recognition, no trend, no forecast and no comparison with
 * a target — none of those is specified anywhere, and an invented figure would
 * be read as fact the moment it appeared next to a real one.
 *
 * Round 2c: the counters on top each open their own list view (`?view=…` on
 * this page), the main list is "לפי לקוח" — every customer with a ledger, the
 * ones in debt first, a single-site customer collapsed to one line that opens
 * the site's money — and "כל החיובים שלא שולמו" is a cross-customer view
 * nested customer ← site ← charge behind one "סינון" panel. No amount on this
 * screen is computed here: every figure is the server's, and a customer with
 * several sites shows each site's balance rather than a sum this page would
 * have to invent.
 *
 * Management only. Every endpoint behind this screen refuses office staff, so
 * a role that cannot read finance is told plainly instead of watching six
 * requests refuse one after another.
 */

type ReceiptRow = FinancialDashboard['receipts']['items'][number];
type ChargeTypeRow = FinancialDashboard['charges']['by_type'][number];
type ExpectedRow = FinancialDashboard['expected_billing']['next_period']['by_site'][number];

/** One site of the receivables list, joined to its customer for grouping. */
interface SiteBalance {
  siteId: string;
  siteName: string;
  customerId: string;
  customerName: string;
  balance: string;
  inCredit: boolean;
}

const PAGE_PATH = '/finance';

/** Charges per page of the cross-customer view (round 2d part 3, item ב). */
const CROSS_PAGE_SIZE = 50;

function financeHref(params: Readonly<Record<string, string | undefined>>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, value);
  }
  const text = query.toString();
  return text === '' ? PAGE_PATH : `${PAGE_PATH}?${text}`;
}

/** '0', '0.00' and friends. A string test — no money is parsed. */
function isZeroMoney(value: string): boolean {
  return /^-?0+(\.0+)?$/.test(value);
}

/**
 * Larger amount first, comparing the decimal strings as strings. This orders
 * rows and computes nothing: no amount is turned into a number.
 */
function byAmountDesc(left: string, right: string): number {
  const key = (value: string): string => {
    const [whole = '0', fraction = ''] = value.split('.');
    return `${whole.padStart(24, '0')}.${fraction.padEnd(4, '0')}`;
  };
  const a = key(left);
  const b = key(right);
  return a < b ? 1 : a > b ? -1 : 0;
}

function isChargeType(value: string | undefined): value is ChargeType {
  return value !== undefined && (CHARGE_TYPES as readonly string[]).includes(value);
}

/**
 * Step one of the run (finding 14, owner approval 2026-10-01): resolve the
 * scope and land on the confirm card, which previews the exact charges. The
 * action issues nothing — it only turns the picked business and branch into
 * one site id, the same resolution the run itself used before.
 */
async function askBilling(formData: FormData) {
  'use server';

  // A server action must be async though this one only re-routes to the
  // confirm card; the await keeps the lint rule's promise honest.
  await Promise.resolve();
  const resolvedSite = customerSiteField(formData);
  const period = optionalTextField(formData, 'period_start');
  const query = new URLSearchParams({ run: '1', confirm: '1' });
  if (period != null) query.set('period_start', period);
  if (resolvedSite !== '') query.set('site_id', resolvedSite);
  redirect(`${PAGE_PATH}?${query.toString()}`);
}

/**
 * Issues the charges for a month, from the confirm card only.
 *
 * Safe to repeat: the run reports what it skipped as already billed rather
 * than silently doing nothing, and the figures come back through the address
 * bar because a server action cannot hand a value to a server-rendered page.
 * `problems` is carried the same way as a count — the detail of each one is
 * read from the run's own log, and the screen says so rather than pretending
 * it has them.
 */
async function bill(formData: FormData) {
  'use server';

  const back = optionalTextField(formData, 'back') ?? PAGE_PATH;
  let issued = 0;
  let already = 0;
  let problems = 0;
  let period = '';
  let amount = '0.00';
  let withVat = '0.00';

  const failure = await runAction(async () => {
    // The confirm card carries the already-resolved site id.
    const resolvedSite = optionalTextField(formData, 'site_id') ?? '';
    const result = await runBilling(serverApiClient(), {
      period_start: optionalTextField(formData, 'period_start'),
      site_id: resolvedSite === '' ? null : resolvedSite,
    });
    issued = result.charges_issued;
    already = result.already_billed;
    problems = result.problems.length;
    period = result.period.start;
    amount = result.total_amount ?? '0.00';
    withVat = result.total_with_vat ?? '0.00';
  });

  revalidatePath(PAGE_PATH);

  if (failure !== null) redirect(withError(back, failure));
  redirect(
    `${withDone(back)}&issued=${String(issued)}&already=${String(already)}&problems=${String(problems)}&period=${period}&amount=${amount}&withvat=${withVat}`,
  );
}

/** 2026-11-01 reads 11/2026 on the screen. */
function monthOf(periodStart: string): string {
  return `${periodStart.slice(5, 7)}/${periodStart.slice(0, 4)}`;
}

export default async function FinancePage({
  searchParams,
}: {
  searchParams: Promise<{
    view?: string;
    from?: string;
    to?: string;
    error?: string;
    done?: string;
    issued?: string;
    already?: string;
    problems?: string;
    period?: string;
    amount?: string;
    withvat?: string;
    run?: string;
    confirm?: string;
    period_start?: string;
    site_id?: string;
    customer_id?: string;
    type?: string;
    paid?: string;
    cursor?: string;
  }>;
}) {
  const params = await searchParams;
  const running = params.run === '1';
  const confirming = running && params.confirm === '1';
  const view = params.view;
  // A row of the owner's "not billed" list opens the run with its site chosen
  // (owner instruction, 2026-09-27, evening); nothing is issued until sent.
  const runSiteId = params.site_id ?? '';
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="כספים" />
        <Card>
          <p className="text-sm text-muted">
            מסכי הכספים — חיובים, תשלומים, זיכויים והוצאות — פתוחים להנהלה בלבד.
          </p>
        </Card>
      </>
    );
  }

  const client = serverApiClient();
  let dashboard: FinancialDashboard;
  let sites: SiteSummary[] = [];

  try {
    const [data, sitePage] = await Promise.all([
      getFinancialDashboard(client, { from: params.from, to: params.to }),
      listSites(client, { limit: 200 }).catch(() => null),
    ]);
    dashboard = data;
    sites = sitePage?.items ?? [];
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const period = { from: params.from, to: params.to };
  const here = financeHref({ view, ...period });
  const home = financeHref(period);

  // The receivables rows, joined to their customer. A site past the sites
  // page's ceiling still shows — as its own group, named by the site.
  const siteById = new Map(sites.map((site) => [site.id, site]));
  const balances: SiteBalance[] = dashboard.receivables.by_site.map((row) => {
    const site = siteById.get(row.site_id);
    return {
      siteId: row.site_id,
      siteName: row.site_name,
      customerId: site?.customer_id ?? row.site_id,
      customerName: site?.customer_name ?? row.site_name,
      balance: row.outstanding_balance,
      inCredit: row.in_credit,
    };
  });

  const inDebt = balances
    .filter((row) => !row.inCredit && !isZeroMoney(row.balance))
    .sort((a, b) => byAmountDesc(a.balance, b.balance));
  const inCredit = balances.filter((row) => row.inCredit);
  const settled = balances.filter((row) => !row.inCredit && isZeroMoney(row.balance));

  /** "חוב ₪X" / "יתרת זכות ₪X" / "אין יתרה" — the same words everywhere. */
  const balanceLine = (row: SiteBalance): string => {
    if (!row.inCredit && isZeroMoney(row.balance)) return 'אין יתרה';
    const display = balanceDisplay(row.balance, { owed: 'חוב' });
    return `${display.label} ${formatMoney(display.amount)}`;
  };

  const siteBalanceRow = (row: SiteBalance, title: string) => (
    <Link
      key={row.siteId}
      href={`/finance/sites/${row.siteId}`}
      className="flex min-h-[48px] items-center justify-between gap-3 rounded-md border border-line bg-white px-3.5 py-2 hover:bg-base"
    >
      <span className="font-heading text-sm font-bold text-ink">{title}</span>
      <span
        className={
          !row.inCredit && !isZeroMoney(row.balance)
            ? 'text-sm font-semibold text-err-text tabular-nums'
            : 'text-sm font-semibold tabular-nums'
        }
      >
        {balanceLine(row)}
      </span>
    </Link>
  );

  /** The nested customer ← site list (principle 9), flattened for one site. */
  const groupedBalances = (rows: readonly SiteBalance[]) =>
    groupRowsBySite(rows, (row) => ({
      customerId: row.customerId,
      customerName: row.customerName,
      siteId: row.siteId,
      siteName: row.siteName,
    })).map((group) =>
      group.items !== undefined ? (
        // A single-site customer goes straight to the site's money.
        siteBalanceRow(group.items[0]!, group.title)
      ) : (
        <div key={group.key}>
          <GroupHeading title={group.title} level="business" />
          <div className="space-y-2">
            {(group.sections ?? []).map((section) =>
              section.items.map((row) => siteBalanceRow(row, section.title)),
            )}
          </div>
        </div>
      ),
    );

  const receiptColumns: readonly Column<ReceiptRow>[] = [
    { header: 'התקבל', cell: (row) => formatInstant(row.paid_at) },
    {
      header: 'סניף',
      cell: (row) => <RowLink href={`/finance/sites/${row.site_id}`} label={row.site_name} />,
    },
    { header: 'סכום', cell: (row) => formatMoney(row.amount), numeric: true },
    { header: 'אמצעי', cell: (row) => paymentMethodLabel(row.method) },
    {
      header: 'החיוב',
      cell: (row) => (
        <RowLink href={`/finance/sites/${row.site_id}/${row.charge_id}`} label="פתיחת החיוב" />
      ),
    },
  ];

  const chargeTypeColumns: readonly Column<ChargeTypeRow>[] = [
    { header: 'סוג החיוב', cell: (row) => labelFor(CHARGE_TYPE_LABELS, row.charge_type) },
    {
      header: 'סטטוס',
      cell: (row) => (
        <StatusBadge status={row.status} label={labelFor(CHARGE_STATUS_LABELS, row.status)} />
      ),
    },
    { header: 'כמות', cell: (row) => String(row.charge_count), numeric: true },
    { header: 'סכום לפני מע״מ', cell: (row) => formatMoney(row.net_total), numeric: true },
    { header: 'מע״מ', cell: (row) => formatMoney(row.vat_total), numeric: true },
  ];

  const expectedColumns: readonly Column<ExpectedRow>[] = [
    // The business, then its branch (finding 3.2): a row names who is billed.
    { header: 'לקוח', cell: (row) => row.customer_name ?? '—' },
    {
      header: 'סניף',
      cell: (row) => <RowLink href={`/customers/${row.site_id}`} label={row.site_name} />,
    },
    { header: 'סוג המסלול', cell: (row) => (row.plan_type === 'frozen' ? 'מוקפא' : 'רגיל') },
    {
      header: 'מחיר חודשי לפני מע״מ',
      cell: (row) => formatMoney(row.monthly_price),
      numeric: true,
    },
    { header: 'בתוקף מ־', cell: (row) => formatDate(row.valid_from) },
    { header: 'נספר', cell: (row) => (row.billable ? 'כן' : 'לא — מחיר אפס') },
  ];

  const periodFilter = (
    <FilterPanel
      action={PAGE_PATH}
      activeCount={params.from !== undefined || params.to !== undefined ? 1 : 0}
      clearHref={financeHref({ view })}
      {...(view === undefined ? {} : { hidden: { view } })}
    >
      <DateField name="from" label="מתאריך" defaultValue={params.from ?? ''} />
      <DateField name="to" label="עד תאריך" defaultValue={params.to ?? ''} />
    </FilterPanel>
  );

  // -------------------------------------------------------------------
  // The counter views: each counter on the main screen opens one of these.
  // -------------------------------------------------------------------

  if (view === 'debts' || view === 'credits') {
    const rows = view === 'debts' ? inDebt : inCredit;
    return (
      <>
        <PageHeader
          title={
            view === 'debts'
              ? `חובות פתוחים · ${String(rows.length)} סניפים`
              : `יתרות זכות · ${String(rows.length)} סניפים`
          }
          description={
            view === 'debts'
              ? `${formatMoney(dashboard.receivables.owed_total)} — חיובים שטרם שולמו, כולל מע״מ, בניכוי הזיכויים של אותו סניף. לחיצה פותחת את כספי הסניף.`
              : `${formatMoney(dashboard.receivables.credit_total)} — סניפים שזיכוייהם עולים על מה שלא שולם. לא מקוזז מהחובות.`
          }
          backHref={home}
          backLabel="חזרה לכספים"
        />
        {rows.length === 0 ? (
          <EmptyState label={view === 'debts' ? 'אין חובות פתוחים.' : 'אין יתרות זכות.'} />
        ) : (
          <div className="space-y-2">{groupedBalances(rows)}</div>
        )}
      </>
    );
  }

  if (view === 'receipts') {
    return (
      <>
        <PageHeader
          title="תקבולים"
          description={`${formatMoney(dashboard.receipts.total)} · ${String(dashboard.receipts.payment_count)} תשלומים שהתקבלו בפועל בתקופה, מתוך יומן התשלומים. כל שורה נפתחת לחיוב ששולם.`}
          backHref={home}
          backLabel="חזרה לכספים"
        />
        <div className="mb-4">{periodFilter}</div>
        <DataTable
          columns={receiptColumns}
          rows={dashboard.receipts.items}
          rowKey={(row) => row.id}
          empty="לא התקבלו תשלומים בתקופה הזו."
        />
      </>
    );
  }

  if (view === 'expected') {
    const next = dashboard.expected_billing.next_period;
    return (
      <>
        <PageHeader
          title="צפי חיובים חודשי"
          description={`מה שהרצת החיובים תנפיק ב־${formatDate(next.period_start)} — חיוב מראש על כל מסלול בתוקף, בלי לידים והצעות.`}
          backHref={home}
          backLabel="חזרה לכספים"
        />
        <Stat
          label={`צפי ל${formatMonth(next.period_start)}`}
          value={`${formatMoney(next.monthly_total)} לפני מע״מ`}
          hint={`${String(next.plan_count)} מסלולים שיהיו בתוקף בראשון לחודש`}
        />
        <Section title="לפי סניף">
          <DataTable
            columns={expectedColumns}
            rows={next.by_site}
            rowKey={(row) => row.plan_id}
            empty="אין מסלולים בתוקף."
          />
        </Section>
      </>
    );
  }

  if (view === 'charges') {
    const paid = params.paid === 'paid' ? 'paid' : params.paid === 'all' ? 'all' : 'unpaid';
    const type = isChargeType(params.type) ? params.type : undefined;
    const customerFilter = params.customer_id === '' ? undefined : params.customer_id;
    const siteFilter = params.site_id === '' ? undefined : params.site_id;

    // One keyset-paged read across every customer (round 2d part 3, item ב):
    // no per-site sweep, no 30-site cap, no caption about what fell off.
    const page = await listAllCharges(client, {
      status: paid === 'all' ? undefined : paid,
      charge_type: type,
      customer_id: customerFilter,
      site_id: siteFilter,
      from: params.from,
      to: params.to,
      cursor: params.cursor ?? null,
      limit: CROSS_PAGE_SIZE,
    });
    const crossRows = page.items;

    const grouped = groupRowsBySite(crossRows, (charge) => ({
      customerId: charge.customer_id,
      customerName: charge.customer_name,
      siteId: charge.site_id,
      siteName: charge.site_name,
    }));

    const filterParams = {
      from: params.from,
      to: params.to,
      type: params.type,
      paid: params.paid,
      customer_id: customerFilter,
      site_id: siteFilter,
    };

    const activeCount = [
      params.from ?? params.to,
      type,
      paid === 'unpaid' ? undefined : paid,
      customerFilter,
      siteFilter,
    ].filter((value) => value !== undefined && value !== '').length;

    const customers = [...new Map(sites.map((site) => [site.customer_id, site.customer_name]))];
    const panelCustomer =
      customerFilter ??
      (siteFilter === undefined
        ? undefined
        : sites.find((site) => site.id === siteFilter)?.customer_id);
    const panelCustomerSites =
      panelCustomer === undefined ? [] : sites.filter((site) => site.customer_id === panelCustomer);

    const chargeRow = (charge: CrossChargeSummary) => (
      <div
        key={charge.id}
        className="flex min-h-[44px] items-center justify-between gap-3 rounded-md border border-line bg-white px-3.5 py-1.5"
      >
        <span className="min-w-0">
          <RowLink
            href={`/finance/sites/${charge.site_id}/${charge.id}`}
            label={labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}
          />
          <span className="block text-xs text-placeholder">
            {charge.billing_period_start === null
              ? `הונפק ${formatInstant(charge.created_at)}`
              : formatMonth(charge.billing_period_start)}
          </span>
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
          title="כל החיובים שלא שולמו"
          description="חיוב אחר חיוב, לקוח ← סניף ← חיוב — רשימה אחת מדופדפת על כל הלקוחות, החדשים ראשונים."
          backHref={home}
          backLabel="חזרה לכספים"
        />

        <div className="mb-4">
          <FilterPanel
            action={PAGE_PATH}
            activeCount={activeCount}
            clearHref={financeHref({ view: 'charges' })}
            hidden={{ view: 'charges' }}
          >
            <DateField name="from" label="מתאריך" defaultValue={params.from ?? ''} />
            <DateField name="to" label="עד תאריך" defaultValue={params.to ?? ''} />
            <SelectField
              name="type"
              label="סוג חיוב"
              defaultValue={type ?? ''}
              options={[
                { value: '', label: 'כל הסוגים' },
                ...CHARGE_TYPES.map((value) => ({ value, label: CHARGE_TYPE_LABELS[value] })),
              ]}
            />
            <SelectField
              name="paid"
              label="שולם / לא שולם"
              defaultValue={paid === 'unpaid' ? '' : paid}
              options={[
                { value: '', label: 'לא שולם' },
                { value: 'paid', label: 'שולם' },
                { value: 'all', label: 'הכול' },
              ]}
            />
            <SelectField
              name="customer_id"
              label="לקוח (עסק)"
              defaultValue={panelCustomer ?? ''}
              options={[
                { value: '', label: 'כל הלקוחות' },
                ...customers.map(([value, label]) => ({ value, label })),
              ]}
            />
            {panelCustomerSites.length > 1 ? (
              <SelectField
                name="site_id"
                label="סניף"
                defaultValue={siteFilter ?? ''}
                options={[
                  { value: '', label: 'כל הסניפים' },
                  ...panelCustomerSites.map((site) => ({ value: site.id, label: site.name })),
                ]}
              />
            ) : null}
          </FilterPanel>
        </div>

        {crossRows.length === 0 ? (
          <EmptyState
            label={
              paid === 'unpaid'
                ? 'אין חיובים פתוחים שעונים על הסינון הזה.'
                : 'אין חיובים שעונים על הסינון הזה.'
            }
          />
        ) : (
          <div className="space-y-3">
            {grouped.map((group) =>
              group.items !== undefined ? (
                <div key={group.key}>
                  <GroupHeading title={group.title} level="business" />
                  <div className="mt-1 space-y-2">{group.items.map(chargeRow)}</div>
                </div>
              ) : (
                <div key={group.key}>
                  <GroupHeading title={group.title} level="business" />
                  {(group.sections ?? []).map((section) => (
                    <div key={section.key} className="mb-2">
                      <GroupHeading title={section.title} level="site" />
                      <div className="mt-1 space-y-2">{section.items.map(chargeRow)}</div>
                    </div>
                  ))}
                </div>
              ),
            )}
          </div>
        )}

        {(page.next_cursor !== null || params.cursor !== undefined) && (
          <div className="mt-3 flex flex-wrap gap-4 text-sm">
            {params.cursor !== undefined && (
              <RowLink
                href={financeHref({ view: 'charges', ...filterParams })}
                label="חזרה לחדשים"
              />
            )}
            {page.next_cursor !== null && (
              <RowLink
                href={financeHref({ view: 'charges', ...filterParams, cursor: page.next_cursor })}
                label="לחיובים ישנים יותר"
              />
            )}
          </div>
        )}

        <Section
          title="חיובים שנוצרו בתקופה, לפי סוג"
          description="מה חויב בתקופה שנבחרה — לא מה שהתקבל. התקבולים בתצוגת התקבולים."
        >
          <DataTable
            columns={chargeTypeColumns}
            rows={dashboard.charges.by_type}
            rowKey={(row) => `${row.charge_type}-${row.status}`}
            empty="לא הונפקו חיובים בתקופה הזו."
          />
        </Section>
      </>
    );
  }

  // -------------------------------------------------------------------
  // The main screen.
  // -------------------------------------------------------------------

  return (
    <>
      <PageHeader
        title="כספים"
        description={
          dashboard.period.from === null && dashboard.period.to === null
            ? 'הפעילות מוצגת לכל התקופה. היתרה הפתוחה תמיד מלאה ואינה מוגבלת לחלון.'
            : `פעילות בין ${formatDate(dashboard.period.from)} ל־${formatDate(dashboard.period.to)}. היתרה הפתוחה אינה מוגבלת לחלון.`
        }
        {...(!running
          ? {
              actions: (
                <LinkButton
                  href={`${here}${here.includes('?') ? '&' : '?'}run=1`}
                  label="הרצת חיובים"
                />
              ),
            }
          : {})}
      />

      <FormError code={params.error} />
      <FormSuccess
        message={
          params.done === '1'
            ? `הרצת החיובים לתקופה ${monthOf(params.period ?? '')} הסתיימה: ${params.issued ?? '0'} חיובים בסך ${formatMoney(params.amount ?? '0.00')} לפני מע"מ (${formatMoney(params.withvat ?? '0.00')} כולל מע"מ), ${params.already ?? '0'} מקורות שכבר חויבו, ${params.problems ?? '0'} מקורות שלא ניתן היה לחייב.`
            : undefined
        }
      />

      {/* Opened from the button at the top (owner instruction, part F). Two
          steps since finding 14 (2026-10-01): the form resolves the scope,
          and the confirm card previews — through the run itself, rolled back
          server-side — exactly what will be issued before anything is. */}
      {running && !confirming && (
        <Section title="הרצת חיובים">
          <FormCard
            title="הנפקת חיובים לחודש"
            description="אם לא בוחרים חודש — החודש הנוכחי. לפני ההנפקה יוצג בדיוק מה יונפק, לאישור."
            action={askBilling}
          >
            <DateField
              name="period_start"
              label="חודש החיוב"
              hint="כל תאריך בתוך החודש המבוקש. ריק = החודש הנוכחי."
            />
            <CustomerSiteFormField
              sites={sites}
              defaultSiteId={runSiteId === '' ? null : runSiteId}
              customerEmptyLabel="כל הלקוחות — הרצה מלאה"
            />
            <SubmitButton label="המשך לאישור" />
          </FormCard>

          <p className="mt-3 text-sm text-muted">{SOS_BILLING_EXPLANATION}</p>
          <p className="mt-2 text-sm text-muted">
            מקור שלא ניתן היה לחייב מדווח בסיכום ההרצה ואינו נעלם בשקט.
          </p>
          <CancelLink href={here} />
        </Section>
      )}

      {confirming &&
        (await (async () => {
          try {
            const previewed = await previewBilling(serverApiClient(), {
              period_start: params.period_start ?? null,
              site_id: params.site_id ?? null,
            });
            if (previewed.charges_issued === 0) {
              return (
                <Section title="אישור הרצת חיובים">
                  <p className="text-sm">אין חיובים להנפקה.</p>
                  <CancelLink href={`${PAGE_PATH}?run=1`} />
                </Section>
              );
            }
            return (
              <Section title="אישור הרצת חיובים">
                <FormCard
                  title={`להנפיק חיובים עבור ${monthOf(previewed.period.start)}?`}
                  description={`יונפקו ${String(previewed.charges_issued)} חיובים בסך ${formatMoney(previewed.total_amount ?? '0.00')} לפני מע"מ (${formatMoney(previewed.total_with_vat ?? '0.00')} כולל מע"מ). הפעולה לא ניתנת לביטול כאן.`}
                  action={bill}
                >
                  <input type="hidden" name="back" value={PAGE_PATH} />
                  {params.period_start !== undefined && (
                    <input type="hidden" name="period_start" value={params.period_start} />
                  )}
                  {params.site_id !== undefined && (
                    <input type="hidden" name="site_id" value={params.site_id} />
                  )}
                  <SubmitButton label="אישור והנפקה" />
                </FormCard>
                <CancelLink href={`${PAGE_PATH}?run=1`} />
              </Section>
            );
          } catch {
            return (
              <Section title="אישור הרצת חיובים">
                <p className="text-sm">לא ניתן היה לחשב את התצוגה המקדימה. נסו שוב.</p>
                <CancelLink href={`${PAGE_PATH}?run=1`} />
              </Section>
            );
          }
        })())}

      <div className="mb-4">{periodFilter}</div>

      <CardGrid>
        <Stat
          label="חובות פתוחים"
          value={formatMoney(dashboard.receivables.owed_total)}
          hint={`${String(dashboard.receivables.owed_site_count)} סניפים חייבים · חיובים שטרם שולמו, כולל מע״מ, בניכוי הזיכויים של אותו סניף — נכון לעכשיו`}
          href={financeHref({ view: 'debts', ...period })}
        />
        {dashboard.receivables.credit_site_count > 0 && (
          <Stat
            label="יתרות זכות"
            value={formatMoney(dashboard.receivables.credit_total)}
            hint={`${String(dashboard.receivables.credit_site_count)} סניפים שזיכוייהם עולים על מה שלא שולם · לא מקוזז מהחובות`}
            href={financeHref({ view: 'credits', ...period })}
          />
        )}
        <Stat
          label="תקבולים בתקופה"
          value={formatMoney(dashboard.receipts.total)}
          hint={`${String(dashboard.receipts.payment_count)} תשלומים שהתקבלו בפועל`}
          href={financeHref({ view: 'receipts', ...period })}
        />
        <Stat
          label="צפי חיובים חודשי"
          value={`${formatMoney(dashboard.expected_billing.next_period.monthly_total)} לפני מע״מ`}
          hint={`ל${formatMonth(dashboard.expected_billing.next_period.period_start)} · ${String(dashboard.expected_billing.next_period.plan_count)} מסלולים שיהיו בתוקף בראשון לחודש · בלי לידים והצעות`}
          href={financeHref({ view: 'expected', ...period })}
        />
        <Stat
          label="זיכויים שהונפקו"
          value={formatMoney(dashboard.credit_notes.issued_total)}
          hint={`${String(dashboard.credit_notes.issued_count)} זיכויים בתקופה · לחיצה פותחת את רשימת כל הזיכויים, כולל הכלליים`}
          href="/finance/credit-notes"
        />
        <Stat
          label="הוצאות שנרשמו"
          value={formatMoney(dashboard.expenses.total)}
          hint="בתקופה שנבחרה — נרשם, לא בהכרח שולם"
          href="/expenses"
        />
      </CardGrid>

      <Section>
        <NavRows>
          <NavRow
            href={financeHref({ view: 'charges', ...period })}
            title="כל החיובים שלא שולמו"
            explanation="חיוב אחר חיוב, לקוח ← סניף ← חיוב, עם סינון לפי תקופה, סוג ולקוח."
          />
          <NavRow
            href={financeHref({ view: 'expected', ...period })}
            title="צפי חיובים חודשי"
            explanation="מה שהרצת החיובים תנפיק בראשון לחודש, סניף אחר סניף."
          />
        </NavRows>
      </Section>

      <Section
        title="לפי לקוח"
        description="חוב לתשלום כולל מע״מ, או יתרת זכות. החייבים תחילה, לפי גובה החוב; לחיצה פותחת את כספי הסניף. רק לקוחות שיש להם חיוב או זיכוי מופיעים כאן."
      >
        {balances.length === 0 ? (
          <EmptyState label="אין יתרות פתוחות." />
        ) : (
          <div className="space-y-2">{groupedBalances([...inDebt, ...inCredit, ...settled])}</div>
        )}
      </Section>
    </>
  );
}
