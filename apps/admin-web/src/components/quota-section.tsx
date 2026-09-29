import { getSiteQuota } from '@argaman/api-client';
import type { QuotaEntry } from '@argaman/api-client';

import { DataTable, Field, FieldGrid, Note, Section } from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatInstant, formatMinutes, formatMonth } from '@/lib/format';

/**
 * The quota ledger for a month (DECISIONS.md section 40): the plan's hours,
 * what the completed visits actually took, and what is left. The catalog's
 * tier hour is an estimate for planning; this is the balance.
 */
export async function QuotaSection({
  siteId,
  period = null,
  showEntries = true,
}: {
  siteId: string;
  period?: string | null;
  showEntries?: boolean;
}) {
  const ledger = await getSiteQuota(serverApiClient(), siteId, period).catch(() => null);
  if (ledger === null) return null;

  const columns: readonly Column<QuotaEntry>[] = [
    { header: 'ביקור', cell: (entry) => formatDate(entry.scheduled_date) },
    {
      header: 'בפועל',
      cell: (entry) =>
        `${formatInstant(entry.actual_start_at)} – ${formatInstant(entry.actual_end_at)}`,
    },
    { header: 'נרשם על חשבון המסלול', cell: (entry) => formatMinutes(entry.minutes) },
    { header: 'מתוכנן', cell: (entry) => formatMinutes(entry.planned_minutes) },
  ];

  const remaining = ledger.remaining_minutes;

  return (
    <Section
      title={`שעות במסלול · ${formatMonth(ledger.period_start)}`}
      description="זמן העבודה של כל ביקור שהסתיים נרשם על חשבון שעות המסלול. השעה בקטלוג היא הערכה לתכנון בלבד. שעות אינן עוברות לחודש הבא."
    >
      {ledger.granted_minutes === null ? (
        <Note>לא היה מסלול בתוקף בראשון לחודש, ולכן אין שעות מסלול לחודש הזה.</Note>
      ) : (
        <FieldGrid>
          <Field
            label="שעות במסלול החודש"
            value={`${formatMinutes(ledger.granted_minutes)} · נוצלו: ${formatMinutes(ledger.used_minutes)}`}
          />
          <Field
            label="יתרה"
            value={
              remaining === null
                ? '—'
                : remaining >= 0
                  ? formatMinutes(remaining)
                  : `מעבר לשעות המסלול: ${formatMinutes(-remaining)}`
            }
          />
        </FieldGrid>
      )}
      {showEntries && ledger.entries.length > 0 && (
        <div className="mt-3">
          <DataTable
            columns={columns}
            rows={ledger.entries}
            rowKey={(entry) => entry.visit_id}
            empty="אין ביקורים שהסתיימו החודש."
          />
        </div>
      )}
    </Section>
  );
}
