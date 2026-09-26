import { listSites } from '@argaman/api-client';
import type { SiteSummary } from '@argaman/api-client';
import { ACCOUNT_OWNER_ONLY, isAccountOwner } from '@argaman/client-core';

import { DataTable, ErrorPanel, Note, PageHeader, RowLink, Section } from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { currentCustomer } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * Which branch's plan to look at.
 *
 * The plan is per site, not per customer: a company can hold a weekly plan on
 * one branch and a fortnightly one on another, and the visits generated for
 * each follow its own terms. So the way in is the site.
 *
 * Account owner only, because the plan carries its price.
 */
export default async function PortalPlanSitesPage() {
  const customer = await currentCustomer();

  if (!isAccountOwner(customer)) {
    return (
      <>
        <PageHeader title="המסלול שלי" />
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </>
    );
  }

  let sites: SiteSummary[];
  try {
    sites = (await listSites(serverApiClient(), { limit: 100 })).items;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<SiteSummary>[] = [
    {
      header: 'סניף',
      cell: (site) => <RowLink href={`/portal/plan/${site.id}`} label={site.name} />,
    },
    { header: 'כתובת', cell: (site) => site.address },
  ];

  return (
    <>
      <PageHeader title="המסלול שלי" description="המסלול הוא לכל סניף בנפרד." />

      <DataTable
        columns={columns}
        rows={sites}
        rowKey={(site) => site.id}
        empty="אין סניפים להצגה."
      />

      <Section>
        <Note>
          שינוי מסלול או הקפאה מתבצעים מול המשרד ובכפוף לתנאי ההתקשרות. המסלול מוצג כאן לקריאה בלבד.
        </Note>
      </Section>
    </>
  );
}
