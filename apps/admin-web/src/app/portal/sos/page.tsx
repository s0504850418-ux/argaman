import { listSos } from '@argaman/api-client';
import type { SosSummary } from '@argaman/api-client';
import { SOS_ARRIVAL_SLA_HOURS, SOS_TEST_CALL_LABEL } from '@argaman/shared-types';

import {
  Badge,
  DataTable,
  ErrorPanel,
  LinkButton,
  Note,
  PageHeader,
  RowLink,
  Section,
  StatusBadge,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatInstant } from '@/lib/format';
import { SOS_STATUS_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * Emergency call-outs raised from this customer's sites.
 *
 * Open to both customer roles. The one thing the matrix withholds from a site
 * employee is spend, and raising an emergency is not spend: it is the person
 * standing in front of a failed freezer at eleven at night, which is exactly
 * who this is for.
 */
export default async function PortalSosPage() {
  let items: SosSummary[];
  try {
    items = (await listSos(serverApiClient(), { limit: 50 })).items;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<SosSummary>[] = [
    {
      header: 'סניף',
      cell: (sos) => (
        <>
          <RowLink href={`/portal/sos/${sos.id}`} label={sos.site_name} />
          {sos.test_mode === true && (
            <>
              {' '}
              <Badge label={SOS_TEST_CALL_LABEL} tone="warning" />
            </>
          )}
        </>
      ),
    },
    { header: 'נפתחה', cell: (sos) => formatInstant(sos.requested_at) },
    { header: 'יעד הגעה', cell: (sos) => formatInstant(sos.arrival_target_at) },
    {
      header: 'סטטוס',
      cell: (sos) => <StatusBadge status={sos.status} label={SOS_STATUS_LABELS[sos.status]} />,
    },
  ];

  return (
    <>
      <PageHeader
        title="קריאות חירום"
        description={`קריאת חירום מיועדת לתקלה שאינה יכולה להמתין לביקור הבא. היעד להגעה הוא ${String(SOS_ARRIVAL_SLA_HOURS)} שעות מתחילת ההתחייבות: מרגע הפתיחה בשעות השירות של הסניף, ומחוץ להן — מפתיחת חלון השירות הבא. היעד המדויק מוצג לפני שליחת הקריאה.`}
        actions={<LinkButton href="/portal/sos/new" label="פתיחת קריאת חירום" tone="danger" />}
      />

      <DataTable
        columns={columns}
        rows={items}
        rowKey={(sos) => sos.id}
        empty="לא נפתחו קריאות חירום."
      />

      <Section>
        <Note>עדכון מצב הקריאה נעשה על ידי הטכנאי שמטפל בה. לשינוי או לביטול פנו למשרד.</Note>
      </Section>
    </>
  );
}
