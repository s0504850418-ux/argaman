import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { getFinancialDashboard, listSiteCharges, listSites, runBilling } from '@argaman/api-client';
import type { ChargeSummary, FinancialDashboard, SiteSummary } from '@argaman/api-client';
import { balanceDisplay, groupRowsBySite } from '@argaman/client-core';
import { CHARGE_TYPES, paymentMethodLabel } from '@argaman/shared-types';
import type { ChargeType } from '@argaman/shared-types';

import { FilterPanel, GroupHeading, NavRow, NavRows } from '@/components/entity-ui';
import {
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
  Note,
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
import { optionalTextField, runAction, withDone, withError } from '@/lib/forms';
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

/** How many sites the cross-customer charges view reads at once. */
const CROSS_SITES_LIMIT = 30;

/** Charges fetched per site in the cross-customer view. */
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
 * Issues the charges for a month.
 *
 * Safe to repeat: the run reports what it skipped as already billed rather
 * than silently doing nothing, and the counts come back through the address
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

  const failure = await runAction(async () => {
    const result = await runBilling(serverApiClient(), {
      period_start: optionalTextField(formData, 'period_start'),
      site_id: optionalTextField(formData, 'site_id'),
    });
    issued = result.charges_issued;
    already = result.already_billed;
    problems = result.problems.length;
  });

  revalidatePath(PAGE_PATH);

  if (failure !== null) redirect(withError(back, failure));
  redirect(
    `${withDone(back)}&issued=${String(issued)}&already=${String(already)}&problems=${String(problems)}`,
  );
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
    run?: string;
    site_id?: string;
    customer_id?: string;
    type?: string;
    paid?: string;
  }>;
}) {
  const params = await searchParams;
  const running = params.run === '1';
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
    {
      header: 'סניף',
      cell: (row) => <RowLink href={`/customers/${row.site_id}`} label={row.site_name} />,
    },
    { header: 'סוג המסלול', cell: (row) => (row.plan_type === 'frozen' ? 'מוקפא' : 'רגיל') },
    { header: 'מחיר חודשי', cell: (row) => formatMoney(row.monthly_price), numeric: true },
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
          value={formatMoney(next.monthly_total)}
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

    // Which sites to read: the chosen one, the chosen customer's, or — with
    // nothing chosen — the sites with an open debt, largest first.
    let targets: { id: string; name: string; customerId: string; customerName: string }[];
    if (siteFilter !== undefined) {
      const site = siteById.get(siteFilter);
      targets =
        site === undefined
          ? []
          : [
              {
                id: site.id,
                name: site.name,
                customerId: site.customer_id,
                customerName: site.customer_name,
              },
            ];
    } else if (customerFilter !== undefined) {
      targets = sites
        .filter((site) => site.customer_id === customerFilter)
        .map((site) => ({
          id: site.id,
          name: site.name,
          customerId: site.customer_id,
          customerName: site.customer_name,
        }));
    } else {
      targets = inDebt.map((row) => ({
        id: row.siteId,
        name: row.siteName,
        customerId: row.customerId,
        customerName: row.customerName,
      }));
    }
    const truncatedSites = targets.length > CROSS_SITES_LIMIT;
    targets = targets.slice(0, CROSS_SITES_LIMIT);

    const pages = await Promise.all(
      targets.map((target) =>
        listSiteCharges(client, target.id, {
          status: paid === 'all' ? undefined : paid === 'paid' ? 'paid' : 'unpaid',
          from: params.from,
          to: params.to,
          limit: CROSS_PAGE_SIZE,
        })
          .then((page) => ({ target, page }))
          .catch(() => null),
      ),
    );

    interface CrossRow {
      charge: ChargeSummary;
      target: (typeof targets)[number];
    }
    const crossRows: CrossRow[] = [];
    const overflowing: string[] = [];
    for (const entry of pages) {
      if (entry === null) continue;
      if (entry.page.next_cursor !== null) overflowing.push(entry.target.name);
      for (const charge of entry.page.items) {
        if (type !== undefined && charge.charge_type !== type) continue;
        crossRows.push({ charge, target: entry.target });
      }
    }

    const grouped = groupRowsBySite(crossRows, (row) => ({
      customerId: row.target.customerId,
      customerName: row.target.customerName,
      siteId: row.target.id,
      siteName: row.target.name,
    }));

    const activeCount = [
      params.from ?? params.to,
      type,
      paid === 'unpaid' ? undefined : paid,
      customerFilter,
      siteFilter,
    ].filter((value) => value !== undefined && value !== '').length;

    const customers = [...new Map(sites.map((site) => [site.customer_id, site.customer_name]))];
    const siteGroups = new Map<string, { value: string; label: string }[]>();
    for (const site of sites) {
      const bucket = siteGroups.get(site.customer_name) ?? [];
      bucket.push({ value: site.id, label: site.name });
      siteGroups.set(site.customer_name, bucket);
    }

    const chargeRow = ({ charge, target }: CrossRow) => (
      <div
        key={charge.id}
        className="flex min-h-[44px] items-center justify-between gap-3 rounded-md border border-line bg-white px-3.5 py-1.5"
      >
        <span className="min-w-0">
          <RowLink
            href={`/finance/sites/${target.id}/${charge.id}`}
            label={labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}
          />
          <span className="block text-xs text-placeholder">
            {charge.billing_period_start === null
              ? `הונפק ${formatInstant(charge.created_at)}`
              : formatMonth(charge.billing_period_start)}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <StatusBadge status={charge.status} label={CHARGE_STATUS_LABELS[charge.status]} />
          <span className="text-sm font-semibold tabular-nums">{formatMoney(charge.total)}</span>
        </span>
      </div>
    );

    return (
      <>
        <PageHeader
          title="כל החיובים שלא שולמו"
          description="חיוב אחר חיוב, לקוח ← סניף ← חיוב. בלי סינון לקוח או סניף מוצגים הסניפים עם חוב פתוח."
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
              label="לקוח"
              defaultValue={customerFilter ?? ''}
              options={[
                { value: '', label: 'כל הלקוחות' },
                ...customers.map(([value, label]) => ({ value, label })),
              ]}
            />
            <SelectField
              name="site_id"
              label="סניף"
              defaultValue={siteFilter ?? ''}
              options={[{ value: '', label: 'כל הסניפים' }]}
              groups={[...siteGroups.entries()].map(([label, options]) => ({ label, options }))}
            />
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

        {truncatedSites && (
          <Section>
            <Note>
              מוצגים {String(CROSS_SITES_LIMIT)} הסניפים עם החוב הגדול ביותר. לסניף אחר — סננו לפי
              לקוח או סניף.
            </Note>
          </Section>
        )}
        {overflowing.length > 0 && (
          <Section>
            <Note>
              בסניפים {overflowing.join(', ')} יש חיובים נוספים מעבר לעמוד הראשון — פתחו את כספי
              הסניף לרשימה המלאה.
            </Note>
          </Section>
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
            ? `הרצת החיובים הסתיימה: ${params.issued ?? '0'} חיובים חדשים, ${params.already ?? '0'} מקורות שכבר חויבו, ${params.problems ?? '0'} מקורות שלא ניתן היה לחייב.`
            : undefined
        }
      />

      {/* Opened from the button at the top (owner instruction, part F). */}
      {running && (
        <Section title="הרצת חיובים">
          <FormCard
            title="הנפקת חיובים לחודש"
            description="אם לא בוחרים חודש — החודש הנוכחי. אפשר להריץ שוב בלי חשש: מה שכבר חויב לא יחויב פעמיים."
            action={bill}
          >
            <input type="hidden" name="back" value={here} />
            <DateField
              name="period_start"
              label="חודש החיוב"
              hint="כל תאריך בתוך החודש המבוקש. ריק = החודש הנוכחי."
            />
            <SelectField
              name="site_id"
              label="סניף"
              defaultValue={runSiteId}
              options={[
                { value: '', label: 'כל הסניפים' },
                ...sites.map((site) => ({
                  value: site.id,
                  label: `${site.customer_name} · ${site.name}`,
                })),
              ]}
            />
            <SubmitButton label="הרצת חיובים" />
          </FormCard>

          <p className="mt-3 text-sm text-muted">{SOS_BILLING_EXPLANATION}</p>
          <p className="mt-2 text-sm text-muted">
            מקור שלא ניתן היה לחייב מדווח בסיכום ההרצה ואינו נעלם בשקט.
          </p>
          <CancelLink href={here} />
        </Section>
      )}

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
          value={formatMoney(dashboard.expected_billing.next_period.monthly_total)}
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
