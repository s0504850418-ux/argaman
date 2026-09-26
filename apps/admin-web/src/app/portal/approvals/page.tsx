import { listOverages, listSites } from '@argaman/api-client';
import type { OverageSummary } from '@argaman/api-client';
import { ACCOUNT_OWNER_ONLY, awaitingDecision, isAccountOwner } from '@argaman/client-core';

import {
  DataTable,
  ErrorPanel,
  Note,
  PageHeader,
  RowLink,
  Section,
  StatusBadge,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatInstant, formatMinutes, formatMoney, orDash } from '@/lib/format';
import { OVERAGE_STATUS_LABELS } from '@/lib/labels';
import { currentCustomer } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * Extra time that needs the account owner's agreement before it is billed.
 *
 * A technician on site who finds the job is larger than the plan covers raises
 * an overage rather than working on and invoicing afterwards; nothing here
 * becomes a charge until somebody agrees to it, and no amount of silence
 * counts as agreement. What silence does cause is the office telephoning
 * instead — that is the manual route, and a request that has gone down it
 * appears here as no longer this page's decision.
 *
 * Only the account owner sees any of it. A site employee raising a ticket is
 * ordinary work; committing their employer to a payment is not.
 */
export default async function PortalApprovalsPage() {
  const customer = await currentCustomer();

  if (!isAccountOwner(customer)) {
    return (
      <>
        <PageHeader title="אישורי תוספת זמן" />
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </>
    );
  }

  const client = serverApiClient();
  let items: OverageSummary[];
  let names: Map<string, string>;
  try {
    const [overages, sites] = await Promise.all([
      listOverages(client, { limit: 50 }),
      listSites(client, { limit: 100 }),
    ]);
    items = overages.items;
    names = new Map(sites.items.map((site) => [site.id, site.name]));
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const waiting = awaitingDecision(items);
  const settled = items.filter((item) => item.status !== 'pending_customer_approval');

  const columns = (linked: boolean): readonly Column<OverageSummary>[] => [
    {
      header: 'סניף',
      cell: (overage) =>
        linked ? (
          <RowLink
            href={`/portal/approvals/${overage.id}`}
            label={orDash(names.get(overage.site_id))}
          />
        ) : (
          orDash(names.get(overage.site_id))
        ),
    },
    { header: 'תוספת זמן', cell: (overage) => formatMinutes(overage.estimated_extra_minutes) },
    {
      header: 'עלות מוערכת',
      cell: (overage) => formatMoney(overage.estimated_extra_cost),
      numeric: true,
    },
    { header: 'נפתחה', cell: (overage) => formatInstant(overage.created_at) },
    {
      header: 'סטטוס',
      cell: (overage) => (
        <StatusBadge status={overage.status} label={OVERAGE_STATUS_LABELS[overage.status]} />
      ),
    },
  ];

  return (
    <>
      <PageHeader title="אישורי תוספת זמן" />

      <Section title="ממתין להחלטתכם">
        <DataTable
          columns={columns(true)}
          rows={waiting}
          rowKey={(overage) => overage.id}
          empty="אין בקשות שממתינות לאישור."
        />
      </Section>

      <Section
        title="בקשות קודמות"
        description="ההחלטה על אלה כבר נרשמה. בקשה שלא נענתה בזמן עוברת לטיפול המשרד, ואז ההחלטה נרשמת בשיחה ולא כאן — גם אז נדרש אישור; אין מסלול שבו חריגה מאושרת מאליה."
      >
        <DataTable
          columns={columns(false)}
          rows={settled}
          rowKey={(overage) => overage.id}
          empty="עדיין לא נרשמו בקשות לתוספת זמן בסניפים שלכם."
        />
      </Section>
    </>
  );
}
