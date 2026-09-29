import type { VisitCustomerResponse, VisitSummary } from '@argaman/api-client';
import { visitAnswerSummary, visitResolutionSummary } from '@argaman/client-core';

import { Card, DataTable, Field, FieldGrid, LinkButton, RowLink } from '@/components/ui';
import type { Column } from '@/components/ui';
import { formatDate, formatDateLong, formatInstant, formatTime, orDash } from '@/lib/format';

/**
 * "בקשות לשינוי מועד" (owner instruction, round 2a item 8, 2026-09-29): the
 * future visits a customer asked to move, the nearest first, each opening the
 * visit where the office acts on it. A request moves nothing by itself; since
 * round 2b item 8 the office can also mark one handled — "טופל" — which takes
 * it off this list and tells the customer in the portal.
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
  resolveHref,
}: {
  visits: readonly VisitSummary[];
  empty: string;
  /**
   * When given, each row carries "טופל" opening this address — the
   * query-param second step where the mark is confirmed with its note.
   */
  resolveHref?: (visit: VisitSummary) => string;
}) {
  const columns: readonly Column<VisitSummary>[] =
    resolveHref === undefined
      ? COLUMNS
      : [
          ...COLUMNS,
          {
            header: 'טיפול',
            cell: (visit) => <LinkButton href={resolveHref(visit)} label="טופל" />,
          },
        ];
  return <DataTable columns={columns} rows={visits} rowKey={(visit) => visit.id} empty={empty} />;
}

/**
 * The customer's latest answer on the staff visit screen: what was asked, by
 * whom and when, so the office sees it before it calls back — and, once the
 * office marked the request handled (round 2b item 8), who marked it, when
 * and the note the customer is shown.
 */
export function VisitCustomerResponseCard({ response }: { response: VisitCustomerResponse }) {
  const resolution = response.resolution ?? null;
  return (
    <Card
      variant={response.action === 'request_change' && resolution === null ? 'accent' : 'plain'}
    >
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
      {resolution !== null && (
        <>
          <p className="mb-3 mt-4 font-heading text-sm font-bold text-ink">
            {visitResolutionSummary(resolution, 'staff')}
          </p>
          <FieldGrid>
            <Field label="מתי" value={formatInstant(resolution.resolved_at)} />
            <Field label="הערת המשרד" value={orDash(resolution.note)} />
          </FieldGrid>
        </>
      )}
    </Card>
  );
}
