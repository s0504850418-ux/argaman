import { outstandingBalance, sum, toMoneyString } from '@argaman/business-rules';
import { asBranded } from '@argaman/shared-types';
import type { ChargeStatus, MoneyString } from '@argaman/shared-types';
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
        where ($1::date is null or created_at >= $1::date)
          and ($2::date is null or created_at < ($2::date + interval '1 day'))
        group by charge_type, status
        order by charge_type, status`,
      [query.from ?? null, query.to ?? null],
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
        where ($1::date is null or issued_at >= $1::date)
          and ($2::date is null or issued_at < ($2::date + interval '1 day'))`,
      [query.from ?? null, query.to ?? null],
    );

    const expensesByCategory = expenseRows.map((row) => ({
      category_name: row.category_name,
      total: row.total,
      expense_count: Number(row.count),
    }));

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
        },
        meta,
      ),
    };
  },
};

export const financialDashboardRoutes = [financialDashboardRoute];
