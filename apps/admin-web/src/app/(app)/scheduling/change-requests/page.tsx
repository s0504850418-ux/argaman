import { listVisits } from '@argaman/api-client';
import type { VisitSummary } from '@argaman/api-client';

import { ErrorPanel, Note, PageHeader, Section } from '@/components/ui';
import { VisitChangeRequestsTable } from '@/components/visit-change-requests';
import { serverApiClient } from '@/lib/api';

export const dynamic = 'force-dynamic';

/**
 * "בקשות לשינוי מועד" — every future visit a customer asked to move (owner
 * instruction, round 2a item 8, 2026-09-29). The full list behind the
 * dashboard's block and the owner's "needs attention" row.
 *
 * A request moves nothing: the visit keeps its date until somebody acts on
 * it, and it leaves this list when the visit is cancelled or done, when the
 * customer confirms after all, or when its day passes.
 */

/** The server's page ceiling; these are requests, not the calendar. */
const PAGE_LIMIT = 200;

export default async function ChangeRequestsPage() {
  let visits: VisitSummary[];
  try {
    visits = (await listVisits(serverApiClient(), { change_requested: true, limit: PAGE_LIMIT }))
      .items;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  return (
    <>
      <PageHeader
        title="בקשות לשינוי מועד"
        description="ביקורים עתידיים שהלקוח ביקש להזיז, הקרוב ראשון."
        backHref="/scheduling"
        backLabel="חזרה ללוח הביקורים"
      />

      <VisitChangeRequestsTable visits={visits} empty="אין בקשות פתוחות לשינוי מועד." />

      <Section>
        <Note>
          הבקשה אינה מזיזה את הביקור. היא יורדת מהרשימה כשהביקור מבוטל או מתקיים, כשהלקוח מאשר בכל
          זאת את המועד, או כשהמועד עובר.
        </Note>
      </Section>
    </>
  );
}
