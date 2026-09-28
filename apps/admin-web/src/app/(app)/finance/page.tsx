import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';

import { getFinancialDashboard, listSites, runBilling } from '@argaman/api-client';
import type { FinancialDashboard, SiteSummary } from '@argaman/api-client';
import { balanceDisplay } from '@argaman/client-core';

import {
  CancelLink,
  Card,
  CardGrid,
  DataTable,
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
  TextField,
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
 * Management only. Every endpoint behind this screen refuses office staff, so
 * a role that cannot read finance is told plainly instead of watching six
 * requests refuse one after another.
 */

type SiteBalance = FinancialDashboard['receivables']['by_site'][number];
type ChargeRow = FinancialDashboard['charges']['by_type'][number];
type ExpenseRow = FinancialDashboard['expenses']['by_category'][number];
type ReceiptRow = FinancialDashboard['receipts']['items'][number];
type ExpectedRow = FinancialDashboard['expected_billing']['next_period']['by_site'][number];

function financeHref(from: string | undefined, to: string | undefined): string {
  const query = new URLSearchParams();
  if (from !== undefined && from !== '') query.set('from', from);
  if (to !== undefined && to !== '') query.set('to', to);
  const text = query.toString();
  return text === '' ? '/finance' : `/finance?${text}`;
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

  const back = optionalTextField(formData, 'back') ?? '/finance';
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

  revalidatePath('/finance');

  if (failure !== null) redirect(withError(back, failure));
  redirect(
    `${withDone(back)}&issued=${String(issued)}&already=${String(already)}&problems=${String(problems)}`,
  );
}

export default async function FinancePage({
  searchParams,
}: {
  searchParams: Promise<{
    from?: string;
    to?: string;
    error?: string;
    done?: string;
    issued?: string;
    already?: string;
    problems?: string;
    run?: string;
    site_id?: string;
  }>;
}) {
  const params = await searchParams;
  const running = params.run === '1';
  // A row of the owner's "not billed" list opens the run with its site chosen
  // (owner instruction, 2026-09-27, evening); nothing is issued until sent.
  const runSiteId = params.site_id ?? '';
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="כספים" />
        <Card>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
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

  const here = financeHref(params.from, params.to);

  const balanceColumns: readonly Column<SiteBalance>[] = [
    {
      header: 'סניף',
      cell: (row) => <RowLink href={`/finance/sites/${row.site_id}`} label={row.site_name} />,
    },
    {
      // A balance below zero is a credit the customer holds, and says so —
      // the same helper and the same words as the customer portal.
      header: 'יתרה',
      cell: (row) => {
        const balance = balanceDisplay(row.outstanding_balance, { owed: 'חוב' });
        return balance.inCredit
          ? `${balance.label} ${formatMoney(balance.amount)}`
          : formatMoney(balance.amount);
      },
      numeric: true,
    },
  ];

  const chargeColumns: readonly Column<ChargeRow>[] = [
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

  const expenseColumns: readonly Column<ExpenseRow>[] = [
    { header: 'קטגוריה', cell: (row) => row.category_name },
    { header: 'כמות', cell: (row) => String(row.expense_count), numeric: true },
    { header: 'סכום', cell: (row) => formatMoney(row.total), numeric: true },
  ];

  const receiptColumns: readonly Column<ReceiptRow>[] = [
    { header: 'התקבל', cell: (row) => formatInstant(row.paid_at) },
    {
      header: 'סניף',
      cell: (row) => <RowLink href={`/finance/sites/${row.site_id}`} label={row.site_name} />,
    },
    { header: 'סכום', cell: (row) => formatMoney(row.amount), numeric: true },
    { header: 'אמצעי', cell: (row) => row.method },
    {
      header: 'החיוב',
      cell: (row) => (
        <RowLink href={`/finance/sites/${row.site_id}/${row.charge_id}`} label="פתיחת החיוב" />
      ),
    },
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
            <TextField
              name="period_start"
              label="חודש החיוב"
              type="date"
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

          <p className="mt-3 text-sm text-neutral-600 dark:text-neutral-400">
            {SOS_BILLING_EXPLANATION}
          </p>
          <p className="mt-2 text-sm text-neutral-600 dark:text-neutral-400">
            מקור שלא ניתן היה לחייב מדווח בסיכום ההרצה ואינו נעלם בשקט.
          </p>
          <CancelLink href={here} />
        </Section>
      )}

      <form className="mb-4 flex flex-wrap items-end gap-3">
        <TextField name="from" label="מתאריך" type="date" defaultValue={params.from ?? ''} />
        <TextField name="to" label="עד תאריך" type="date" defaultValue={params.to ?? ''} />
        <SubmitButton label="הצגה" />
      </form>

      <CardGrid>
        <Stat
          label="חובות פתוחים"
          value={formatMoney(dashboard.receivables.owed_total)}
          hint={`${String(dashboard.receivables.owed_site_count)} סניפים חייבים · חיובים שטרם שולמו, כולל מע״מ, בניכוי הזיכויים של אותו סניף — נכון לעכשיו`}
          href={`${here}#balances`}
        />
        {dashboard.receivables.credit_site_count > 0 && (
          <Stat
            label="יתרות זכות"
            value={formatMoney(dashboard.receivables.credit_total)}
            hint={`${String(dashboard.receivables.credit_site_count)} סניפים שזיכוייהם עולים על מה שלא שולם · לא מקוזז מהחובות`}
            href={`${here}#balances`}
          />
        )}
        <Stat
          label="תקבולים בתקופה"
          value={formatMoney(dashboard.receipts.total)}
          hint={`${String(dashboard.receipts.payment_count)} תשלומים שהתקבלו בפועל`}
          href={`${here}#receipts`}
        />
        <Stat
          label="צפי חיובים חודשי"
          value={formatMoney(dashboard.expected_billing.next_period.monthly_total)}
          hint={`ל${formatMonth(dashboard.expected_billing.next_period.period_start)} · ${String(dashboard.expected_billing.next_period.plan_count)} מסלולים שיהיו בתוקף בראשון לחודש · בלי לידים והצעות`}
          href={`${here}#expected`}
        />
        <Stat
          label="זיכויים שהונפקו"
          value={formatMoney(dashboard.credit_notes.issued_total)}
          hint={`${String(dashboard.credit_notes.issued_count)} זיכויים בתקופה`}
          href={`${here}#balances`}
        />
        <Stat
          label="הוצאות שנרשמו"
          value={formatMoney(dashboard.expenses.total)}
          hint="בתקופה שנבחרה — נרשם, לא בהכרח שולם"
          href="/expenses"
        />
      </CardGrid>

      <div id="balances">
        <Section
          title="יתרות לפי סניף"
          description="חוב לתשלום, כולל מע״מ — או יתרת זכות, כשזיכויי הסניף עולים על מה שלא שולם. רק סניפים שיש להם חיוב או זיכוי מופיעים כאן."
        >
          <DataTable
            columns={balanceColumns}
            rows={dashboard.receivables.by_site}
            rowKey={(row) => row.site_id}
            empty="אין יתרות פתוחות."
          />
        </Section>
      </div>

      <Section
        title="חיובים שנוצרו, לפי סוג"
        description="מה חויב בתקופה — לא מה שהתקבל. התקבולים בטבלה הבאה."
      >
        <DataTable
          columns={chargeColumns}
          rows={dashboard.charges.by_type}
          rowKey={(row) => `${row.charge_type}-${row.status}`}
          empty="לא הונפקו חיובים בתקופה הזו."
        />
      </Section>

      <div id="receipts">
        <Section
          title="תקבולים"
          description="כסף שהתקבל בפועל בתקופה, מתוך יומן התשלומים. כל שורה נפתחת לחיוב ששולם."
        >
          <DataTable
            columns={receiptColumns}
            rows={dashboard.receipts.items}
            rowKey={(row) => row.id}
            empty="לא התקבלו תשלומים בתקופה הזו."
          />
        </Section>
      </div>

      <div id="expected">
        <Section
          title="צפי חיובים חודשי"
          description={`המחיר החודשי של כל מסלול שיהיה בתוקף ב־${formatDate(dashboard.expected_billing.next_period.period_start)}, על סניף פעיל — מה שהרצת החיובים תנפיק באותו יום (חיוב מראש). מסלול שמתחלף בראשון לחודש נספר במחיר החדש. לידים והצעות מחיר אינם נספרים. היום בתוקף ${String(dashboard.expected_billing.plan_count)} מסלולים, ${formatMoney(dashboard.expected_billing.monthly_total)} לחודש.`}
        >
          <DataTable
            columns={expectedColumns}
            rows={dashboard.expected_billing.next_period.by_site}
            rowKey={(row) => row.plan_id}
            empty="אין מסלולים בתוקף."
          />
        </Section>
      </div>

      <Section title="הוצאות לפי קטגוריה">
        <DataTable
          columns={expenseColumns}
          rows={dashboard.expenses.by_category}
          rowKey={(row) => row.category_name}
          empty="לא נרשמו הוצאות בתקופה הזו."
        />
      </Section>
    </>
  );
}
