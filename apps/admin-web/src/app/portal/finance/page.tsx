import { listSiteCharges, listSites } from '@argaman/api-client';
import type { SiteSummary } from '@argaman/api-client';
import { ACCOUNT_OWNER_ONLY, balanceDisplay, isAccountOwner } from '@argaman/client-core';

import { DataTable, ErrorPanel, Note, PageHeader, RowLink, Section } from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatMoney } from '@/lib/format';
import { currentCustomer } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * What each branch owes, and the way in to why.
 *
 * The balance is the server's figure, not a sum of the rows on the page: it is
 * every unpaid charge including VAT, less every credit note for the site. Two
 * numbers that disagree — one totalled here and one computed there — would be
 * worse than one, and a paginated list can only ever total part of the truth.
 *
 * Account owner only, and refused rather than empty for anyone else. Money is
 * the one thing the customer half of the matrix withholds from a site employee.
 */

/** Enough sites for the balances to be worth fetching in one go. */
const BALANCE_SITES = 25;

interface SiteBalance {
  site: SiteSummary;
  balance: string;
}

export default async function PortalFinancePage() {
  const customer = await currentCustomer();

  if (!isAccountOwner(customer)) {
    return (
      <>
        <PageHeader title="חיובים ויתרה" />
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </>
    );
  }

  const client = serverApiClient();
  let balances: SiteBalance[];
  let truncated: boolean;
  try {
    const sites = await listSites(client, { limit: BALANCE_SITES });
    balances = await Promise.all(
      sites.items.map(async (site) => {
        const charges = await listSiteCharges(client, site.id, { limit: 1 });
        return { site, balance: charges.outstanding_balance };
      }),
    );
    truncated = sites.meta.next_cursor != null;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<SiteBalance>[] = [
    {
      header: 'סניף',
      cell: (row) => <RowLink href={`/portal/finance/${row.site.id}`} label={row.site.name} />,
    },
    { header: 'כתובת', cell: (row) => row.site.address },
    {
      header: 'יתרה',
      cell: (row) => {
        // One helper for every screen: the label, and the amount without a sign.
        const balance = balanceDisplay(row.balance, { owed: 'לתשלום' });
        return `${balance.label} ${formatMoney(balance.amount)}`;
      },
      numeric: true,
    },
  ];

  return (
    <>
      <PageHeader
        title="חיובים ויתרה"
        description="היתרה כוללת מע״מ ומקזזת זיכויים שניתנו. תשלום נרשם על ידי ההנהלה, ולכן אינו מתבצע מכאן."
      />

      <DataTable
        columns={columns}
        rows={balances}
        rowKey={(row) => row.site.id}
        empty="אין סניפים להצגה."
      />

      {truncated && (
        <Section>
          <Note>מוצגות היתרות של {String(BALANCE_SITES)} הסניפים הראשונים.</Note>
        </Section>
      )}
    </>
  );
}
