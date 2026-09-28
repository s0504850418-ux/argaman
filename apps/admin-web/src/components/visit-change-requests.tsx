import type { VisitCustomerResponse, VisitSummary } from '@argaman/api-client';
import { visitAnswerSummary } from '@argaman/client-core';

import { Card, DataTable, Field, FieldGrid, RowLink } from '@/components/ui';
import type { Column } from '@/components/ui';
import { formatDate, formatDateLong, formatInstant, formatTime, orDash } from '@/lib/format';

/**
 * "בקשות לשינוי מועד" (owner instruction, round 2a item 8, 2026-09-29): the
 * future visits a customer asked to move, the nearest first, each opening the
 * visit where the office acts on it. A request moves nothing by itself.
 */

const COLUMNS: readonly Column<VisitSummary>[] = [
  {
    header: 'סניף',
    cell: (visit) => <RowLink href={`/scheduling/${visit.id}`} label={visit.site_name} />,
  },
  { header: 'מועד הביקור', cell: (visit) => formatDateLong(visit.scheduled_date) },
  { header: 'שעה', cell: (visit) => formatTime(visit.scheduled_start_time), numeric: true },
  {
    header: 'מועד מבוקש',
    cell: (visit) => formatDate(visit.customer_response?.requested_date ?? null),
  },
  { header: 'הערת הלקוח', cell: (visit) => orDash(visit.customer_response?.note ?? null) },
  { header: 'ביקש/ה', cell: (visit) => orDash(visit.customer_response?.responded_by_name ?? null) },
  {
    header: 'נשלחה',
    cell: (visit) => formatInstant(visit.customer_response?.responded_at ?? null),
  },
];

export function VisitChangeRequestsTable({
  visits,
  empty,
}: {
  visits: readonly VisitSummary[];
  empty: string;
}) {
  return <DataTable columns={COLUMNS} rows={visits} rowKey={(visit) => visit.id} empty={empty} />;
}

/**
 * The customer's latest answer on the staff visit screen, read-only: what was
 * asked, by whom and when, so the office sees it before it calls back.
 */
export function VisitCustomerResponseCard({ response }: { response: VisitCustomerResponse }) {
  return (
    <Card variant={response.action === 'request_change' ? 'accent' : 'plain'}>
      <p className="mb-3 font-heading text-sm font-bold text-ink">
        {visitAnswerSummary(response, 'staff', formatDate)}
      </p>
      <FieldGrid>
        {response.action === 'request_change' && (
          <Field label="מועד מבוקש" value={formatDate(response.requested_date)} />
        )}
        <Field label="הערת הלקוח" value={orDash(response.note)} />
        <Field label="נשלחה" value={formatInstant(response.responded_at)} />
      </FieldGrid>
    </Card>
  );
}
