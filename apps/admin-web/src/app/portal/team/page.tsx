import { listCustomerUsers, listSites } from '@argaman/api-client';
import type { CustomerUserSummary } from '@argaman/api-client';
import { ACCOUNT_OWNER_ONLY, isAccountOwner, reachesEverySite } from '@argaman/client-core';

import { Badge, DataTable, ErrorPanel, Note, PageHeader, RowLink, Section } from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { orDash } from '@/lib/format';
import { CUSTOMER_USER_ROLE_LABELS } from '@/lib/labels';
import { currentCustomer } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * The people in this organisation, and which branches each of them sees.
 *
 * The account owner holds exactly one authority here — which sites a colleague
 * can reach. They cannot disable an account, cannot change a role and cannot
 * create a person: those are Argaman's, and creating an account touches the
 * identity service. The page says so rather than showing controls that would
 * be refused.
 */
export default async function PortalTeamPage() {
  const customer = await currentCustomer();

  if (!isAccountOwner(customer)) {
    return (
      <>
        <PageHeader title="משתמשים והרשאות" />
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </>
    );
  }

  const client = serverApiClient();
  let users: CustomerUserSummary[];
  let names: Map<string, string>;
  try {
    const [people, sites] = await Promise.all([
      listCustomerUsers(client),
      listSites(client, { limit: 100 }),
    ]);
    users = people;
    names = new Map(sites.items.map((site) => [site.id, site.name]));
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const reach = (user: CustomerUserSummary): string =>
    reachesEverySite(user)
      ? 'כל הסניפים של הלקוח'
      : user.site_ids.length === 0
        ? 'לא הוגדרו סניפים'
        : user.site_ids.map((id) => names.get(id) ?? 'סניף').join(' · ');

  const columns: readonly Column<CustomerUserSummary>[] = [
    {
      header: 'שם',
      cell: (user) =>
        reachesEverySite(user) ? (
          user.full_name
        ) : (
          <RowLink href={`/portal/team/${user.id}`} label={user.full_name} />
        ),
    },
    { header: 'דואר אלקטרוני', cell: (user) => orDash(user.email) },
    { header: 'הרשאה', cell: (user) => CUSTOMER_USER_ROLE_LABELS[user.role] },
    { header: 'סניפים', cell: (user) => reach(user) },
    {
      header: 'מצב',
      cell: (user) =>
        user.status === 'active' ? (
          <Badge label="פעיל" tone="positive" />
        ) : (
          <Badge label="מושבת" tone="neutral" />
        ),
    },
  ];

  return (
    <>
      <PageHeader title="משתמשים והרשאות" />

      <DataTable
        columns={columns}
        rows={users}
        rowKey={(user) => user.id}
        empty="אין משתמשים להצגה."
      />

      <Section title="מה נעשה מכאן ומה לא">
        <Note>
          מכאן נקבע לאילו סניפים כל עובד נכנס. פתיחת משתמש חדש, איפוס סיסמה, שינוי הרשאה והשבתת
          חשבון מתבצעים על ידי ארגמן — פנו למשרד. בעל החשבון הראשי רואה את כל הסניפים של הלקוח, ולכן
          אין לו רשימת סניפים שניתן לערוך.
        </Note>
      </Section>
    </>
  );
}
