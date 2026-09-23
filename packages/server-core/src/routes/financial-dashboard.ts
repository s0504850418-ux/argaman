import {
  addDaysToIsoDate,
  businessDate,
  businessLocalToInstant,
  isBillableAmount,
  outstandingBalance,
  sum,
  toMoneyString,
} from '@argaman/business-rules';
import { asBranded } from '@argaman/shared-types';
import type { ChargeStatus, IsoDate, MoneyString } from '@argaman/shared-types';
import { z } from 'zod';

import { assertAuthorized } from '../authorization.ts';
import { success } from '../http.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * The financial dashboard.
 *
 * Deliberately small, and the reason is worth stating plainly: **no frozen
 * document defines a single financial KPI.** `PERMISSION_MATRIX.md` has one
 * row granting `owner_admin` a "Financial Dashboard", Doc 2 lists the word
 * "Dashboards" once in a build order, and that is the entirety of the
 * specification. There is no named metric, no chart, no comparison, no target
 * and no period.
 *
 * So this reports exactly two kinds of figure and invents nothing:
 *
 *   * **The one formula the documents state.** ERD.md section 8: "Net amount
 *     owed by a site = SUM(charges.amount WHERE status='unpaid') minus
 *     SUM(credit_notes.amount) for that site, computed at the
 *     financial-reporting layer, not double-stored." Computed here, per site
 *     and in total, through the same shared rule the charge list uses.
 *   * **Sums of columns that already exist.** Charges grouped by type and
 *     status, expenses grouped by category, credits issued. These are the
 *     ledger read back, not derived measures.
 *
 * What is absent is absent on purpose: no revenue recognition, no margin, no
 * profit, no month-on-month trend, no forecast. Each would need a definition
 * nobody has given, and a dashboard figure nobody specified is a figure nobody
 * can check.
 *
 * Tenant-wide, because the only role that can see it — `owner_admin` — is not
 * scoped to one site.
 */

const dashboardQuerySchema = z.object({
  /** Bounds the activity figures. The balance is always as of now. */
  from: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullish(),
  to: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullish(),
});

type DashboardQuery = z.infer<typeof dashboardQuerySchema>;

/**
 * The window as instants, bounded by the business day.
 *
 * `from` and `to` are business dates, and the columns they bound —
 * `created_at`, `paid_at`, `issued_at` — are instants. Comparing a date to
 * an instant lets Postgres attach the session's timezone, which is UTC, so a
 * payment recorded at 00:30 on the first of the month in Jerusalem would be
 * counted in the month before. The bounds are resolved through the same
 * timezone helper every other business-time rule uses: midnight at the start
 * of `from`, and midnight at the start of the day after `to`, exclusive.
 * Expenses carry a business date of their own and are compared as dates.
 */
function windowInstants(query: DashboardQuery): { fromAt: string | null; toAt: string | null } {
  return {
    fromAt:
      query.from == null
        ? null
        : businessLocalToInstant(asBranded<IsoDate>(query.from)).toISOString(),
    toAt:
      query.to == null
        ? null
        : businessLocalToInstant(addDaysToIsoDate(asBranded<IsoDate>(query.to), 1)).toISOString(),
  };
}

export const financialDashboardRoute: RouteDefinition<never, DashboardQuery> = {
  method: 'GET',
  pattern: '/financial-dashboard',
  querySchema: dashboardQuerySchema,
  handle: async ({ context, database, query, meta }) => {
    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'financial_dashboard',
      action: 'view_financials',
    });

    /*
     * Receivables, per site.
     *
     * Every charge and every credit is loaded rather than summed in SQL, so
     * the arithmetic runs through the one money implementation the rest of the
     * system uses. A `sum()` in Postgres and a `sum()` in the service that
     * disagreed by an agora would be a very slow thing to find.
     */
    const chargeRows = await database.query<{
      site_id: string;
      site_name: string;
      amount: string;
      vat_amount: string;
      status: ChargeStatus;
    }>(
      `select c.site_id, s.name as site_name, c.amount::text as amount,
              c.vat_amount::text as vat_amount, c.status::text as status
         from public.charges c
         join public.sites s on s.id = c.site_id
        where s.deleted_at is null`,
    );

    const creditRows = await database.query<{ site_id: string; amount: string }>(
      `select site_id, amount::text as amount from public.credit_notes`,
    );

    const siteNames = new Map<string, string>();
    const chargesBySite = new Map<
      string,
      { amount: MoneyString; vatAmount: MoneyString; status: ChargeStatus }[]
    >();

    for (const row of chargeRows) {
      siteNames.set(row.site_id, row.site_name);
      const bucket = chargesBySite.get(row.site_id) ?? [];
      bucket.push({
        amount: asBranded<MoneyString>(row.amount),
        vatAmount: asBranded<MoneyString>(row.vat_amount),
        status: row.status,
      });
      chargesBySite.set(row.site_id, bucket);
    }

    const creditsBySite = new Map<string, { amount: MoneyString }[]>();
    for (const row of creditRows) {
      const bucket = creditsBySite.get(row.site_id) ?? [];
      bucket.push({ amount: asBranded<MoneyString>(row.amount) });
      creditsBySite.set(row.site_id, bucket);
    }

    const bySite = [...siteNames.entries()]
      .map(([siteId, siteName]) => ({
        site_id: siteId,
        site_name: siteName,
        outstanding_balance: outstandingBalance({
          charges: chargesBySite.get(siteId) ?? [],
          creditNotes: creditsBySite.get(siteId) ?? [],
        }),
      }))
      .sort((left, right) => (left.site_name < right.site_name ? -1 : 1));

    const window = windowInstants(query);

    // Activity inside the window, grouped by the columns the ledger already
    // carries. Nothing derived.
    const byType = await database.query<{
      charge_type: string;
      status: string;
      count: string;
      net: string;
      vat: string;
    }>(
      `select charge_type::text as charge_type, status::text as status, count(*)::text as count,
              sum(amount)::text as net, sum(vat_amount)::text as vat
         from public.charges
        where ($1::timestamptz is null or created_at >= $1::timestamptz)
          and ($2::timestamptz is null or created_at < $2::timestamptz)
        group by charge_type, status
        order by charge_type, status`,
      [window.fromAt, window.toAt],
    );

    const expenseRows = await database.query<{
      category_name: string;
      total: string;
      count: string;
    }>(
      `select c.name as category_name, sum(e.amount)::text as total, count(*)::text as count
         from public.expenses e
         join public.expense_categories c on c.id = e.category_id
        where e.deleted_at is null
          and ($1::date is null or e.date >= $1::date)
          and ($2::date is null or e.date <= $2::date)
        group by c.name
        order by c.name`,
      [query.from ?? null, query.to ?? null],
    );

    const creditsInPeriod = await database.query<{ amount: string }>(
      `select amount::text as amount from public.credit_notes
        where ($1::timestamptz is null or issued_at >= $1::timestamptz)
          and ($2::timestamptz is null or issued_at < $2::timestamptz)`,
      [window.fromAt, window.toAt],
    );

    const expensesByCategory = expenseRows.map((row) => ({
      category_name: row.category_name,
      total: row.total,
      expense_count: Number(row.count),
    }));

    /*
     * Receipts: money that actually arrived, inside the window.
     *
     * A charge created and a payment received are two different numbers and
     * stay two (owner instruction, 2026-09-23). `payments` is the ledger of
     * the second, one row per charge because partial payments do not exist,
     * so a sum of it is exactly "cash received", with the charge and the site
     * beside each row so the figure opens to what it is made of.
     */
    const paymentRows = await database.query<{
      id: string;
      charge_id: string;
      site_id: string;
      site_name: string;
      amount: string;
      net_amount: string;
      vat_amount: string;
      method: string;
      paid_at: Date;
    }>(
      `select p.id, p.charge_id, c.site_id, s.name as site_name, p.amount::text as amount,
              c.amount::text as net_amount, c.vat_amount::text as vat_amount,
              p.method, p.paid_at
         from public.payments p
         join public.charges c on c.id = p.charge_id
         join public.sites s on s.id = c.site_id
        where ($1::timestamptz is null or p.paid_at >= $1::timestamptz)
          and ($2::timestamptz is null or p.paid_at < $2::timestamptz)
        order by p.paid_at desc`,
      [window.fromAt, window.toAt],
    );

    const receiptsBySite = new Map<string, { site_name: string; amounts: string[] }>();
    for (const row of paymentRows) {
      const bucket = receiptsBySite.get(row.site_id) ?? { site_name: row.site_name, amounts: [] };
      bucket.amounts.push(row.amount);
      receiptsBySite.set(row.site_id, bucket);
    }

    /*
     * Expected billing: what the plans in force today will bill next month.
     *
     * Not a forecast and not a pipeline: the monthly price each active site's
     * current plan version carries, which is exactly what `billPlans` issues
     * on the first of the month (billing-service.ts). A frozen plan appears at
     * its frozen price, and one priced at zero is listed and not counted, as
     * billing skips it. Leads and quotes are never in this number.
     */
    const asOf = businessDate(context.now);
    const planRows = await database.query<{
      plan_id: string;
      site_id: string;
      site_name: string;
      plan_type: string;
      monthly_price: string;
      valid_from: string;
    }>(
      `select p.id as plan_id, p.site_id, s.name as site_name, p.plan_type::text as plan_type,
              p.monthly_price::text as monthly_price, p.valid_from::text as valid_from
         from public.site_plans p
         join public.sites s on s.id = p.site_id
        where s.deleted_at is null
          and s.status = 'active'
          and p.valid_from <= $1::date
          and (p.valid_to is null or p.valid_to > $1::date)
        order by s.name, p.site_id`,
      [asOf],
    );
    const billablePlans = planRows.filter((row) => isBillableAmount(row.monthly_price));

    return {
      status: 200,
      body: success(
        {
          period: { from: query.from ?? null, to: query.to ?? null },
          receivables: {
            // The formula ERD.md section 8 states, summed across every site.
            outstanding_balance: toMoneyString(sum(bySite.map((site) => site.outstanding_balance))),
            by_site: bySite,
          },
          charges: {
            // The charges created in the window, as one figure: the net
            // amounts of every row below, whatever their status. A charge
            // created is not a payment received; the receipts are below.
            charge_count: byType.reduce((total, row) => total + Number(row.count), 0),
            net_total: toMoneyString(sum(byType.map((row) => row.net))),
            vat_total: toMoneyString(sum(byType.map((row) => row.vat))),
            by_type: byType.map((row) => ({
              charge_type: row.charge_type,
              status: row.status,
              charge_count: Number(row.count),
              net_total: row.net,
              vat_total: row.vat,
            })),
          },
          expenses: {
            total: toMoneyString(sum(expensesByCategory.map((entry) => entry.total))),
            by_category: expensesByCategory,
          },
          credit_notes: {
            issued_total: toMoneyString(sum(creditsInPeriod.map((row) => row.amount))),
            issued_count: creditsInPeriod.length,
          },
          receipts: {
            /*
             * `total` is what arrived: a payment settles a charge in full,
             * so it is the charge's amount with VAT. `net_total` is the same
             * money without the VAT, read from the charges the payments
             * settled — the ledger's own columns, not a division by a rate —
             * so a screen that shows every figure before VAT can show this one
             * the same way and say what the gross was.
             */
            total: toMoneyString(sum(paymentRows.map((row) => row.amount))),
            net_total: toMoneyString(sum(paymentRows.map((row) => row.net_amount))),
            vat_total: toMoneyString(sum(paymentRows.map((row) => row.vat_amount))),
            payment_count: paymentRows.length,
            by_site: [...receiptsBySite.entries()]
              .map(([siteId, bucket]) => ({
                site_id: siteId,
                site_name: bucket.site_name,
                total: toMoneyString(sum(bucket.amounts)),
                payment_count: bucket.amounts.length,
              }))
              .sort((left, right) => (left.site_name < right.site_name ? -1 : 1)),
            items: paymentRows.map((row) => ({
              id: row.id,
              charge_id: row.charge_id,
              site_id: row.site_id,
              site_name: row.site_name,
              amount: row.amount,
              net_amount: row.net_amount,
              vat_amount: row.vat_amount,
              method: row.method,
              paid_at: row.paid_at.toISOString(),
            })),
          },
          expected_billing: {
            as_of: asOf,
            monthly_total: toMoneyString(sum(billablePlans.map((row) => row.monthly_price))),
            plan_count: billablePlans.length,
            by_site: planRows.map((row) => ({
              site_id: row.site_id,
              site_name: row.site_name,
              plan_id: row.plan_id,
              plan_type: row.plan_type,
              monthly_price: row.monthly_price,
              valid_from: row.valid_from,
              billable: isBillableAmount(row.monthly_price),
            })),
          },
        },
        meta,
      ),
    };
  },
};

export const financialDashboardRoutes = [financialDashboardRoute];
