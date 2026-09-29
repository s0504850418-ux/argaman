import { getVisit } from '@argaman/api-client';
import type { DayVisit } from '@argaman/api-client';
import { visitAnswerSummary, visitResolutionSummary } from '@argaman/client-core';

import {
  Card,
  DataTable,
  ErrorPanel,
  Field,
  FieldGrid,
  PageHeader,
  RowLink,
  Section,
  StatusBadge,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatDateLong, formatInstant, formatMinutes, formatTime } from '@/lib/format';
import { TICKET_STATUS_LABELS, VISIT_STATUS_LABELS } from '@/lib/labels';

export const dynamic = 'force-dynamic';

/**
 * One visit, read-only: the visit report a document row opens (owner
 * instruction, round 2a item 8b, 2026-09-29) — when it was, when the work
 * began and ended, and the tickets handled on it, each opening its own page
 * with the technician's photographs.
 *
 * `GET /visits/:id` already carries the tickets and is scoped to the sites
 * this customer user reaches, so a visit of another customer is refused by
 * the API, not hidden here. The office's cancellation reason is never in a
 * customer's answer.
 */

type VisitTicket = DayVisit['tickets'][number];

export default async function PortalVisitPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  try {
    const visit = await getVisit(serverApiClient(), id);

    const ticketColumns: readonly Column<VisitTicket>[] = [
      {
        header: 'קריאה',
        cell: (ticket) => <RowLink href={`/portal/tickets/${ticket.id}`} label={ticket.title} />,
      },
      {
        header: 'סטטוס',
        cell: (ticket) => (
          <StatusBadge status={ticket.status} label={TICKET_STATUS_LABELS[ticket.status]} />
        ),
      },
      { header: 'תמונת סיום', cell: (ticket) => (ticket.has_after_photo ? 'יש' : 'אין') },
    ];

    const response = visit.customer_response ?? null;

    return (
      <>
        <PageHeader
          title={`${visit.status === 'completed' ? 'דוח ביקור' : 'ביקור'} — ${visit.site_name}`}
          description={visit.site_address}
          backHref="/portal/documents"
          backLabel="חזרה למסמכים"
          actions={<StatusBadge status={visit.status} label={VISIT_STATUS_LABELS[visit.status]} />}
        />

        <Card>
          <FieldGrid>
            <Field label="מועד" value={formatDateLong(visit.scheduled_date)} />
            <Field label="שעה מתוכננת" value={formatTime(visit.scheduled_start_time)} />
            <Field label="משך מתוכנן" value={formatMinutes(visit.planned_duration_minutes)} />
            <Field label="התחלה בפועל" value={formatInstant(visit.actual_start_at)} />
            <Field label="סיום בפועל" value={formatInstant(visit.actual_end_at)} />
            {response !== null && (
              <Field
                label="התשובה שלכם"
                value={visitAnswerSummary(response, 'customer', formatDate)}
              />
            )}
            {/* "המשרד טיפל בבקשה" — the office marked the request handled (round 2b item 8). */}
            {response?.resolution != null && (
              <Field
                label="מצב הבקשה"
                value={visitResolutionSummary(response.resolution, 'customer')}
              />
            )}
          </FieldGrid>
        </Card>

        <Section title="הקריאות שטופלו בביקור">
          <DataTable
            columns={ticketColumns}
            rows={visit.tickets}
            rowKey={(ticket) => ticket.id}
            empty="לא היו קריאות משויכות לביקור הזה."
          />
        </Section>
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
