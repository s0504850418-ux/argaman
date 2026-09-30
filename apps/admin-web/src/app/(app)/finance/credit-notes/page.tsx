import { listCreditNotes } from '@argaman/api-client';
import type { CreditNoteSummary } from '@argaman/api-client';

import { Badge, Card, DataTable, ErrorPanel, PageHeader, RowLink } from '@/components/ui';
import type { Column } from '@/components/ui';
import { currentActor, hasRole } from '@/lib/actor';
import { serverApiClient } from '@/lib/api';
import { formatInstant, formatMoney } from '@/lib/format';

export const dynamic = 'force-dynamic';

/**
 * Every credit the business has issued, newest first (round 2d part 3,
 * item א).
 *
 * Until this page, a credit against a charge was readable only on its
 * charge's page and a general credit — one tied to no charge — appeared on no
 * screen at all: the dashboard's "זיכויים שהונפקו" counter had nothing behind
 * it. Owner only, like every credit in the matrix; read-only — issuing stays
 * on the charge and site pages, where the ceiling is in front of the eyes.
 */

const PAGE_SIZE = 50;

function hereHref(cursor?: string): string {
  return cursor === undefined ? '/finance/credit-notes' : `/finance/credit-notes?cursor=${cursor}`;
}

export default async function CreditNotesPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const query = await searchParams;
  const actor = await currentActor();

  if (!hasRole(actor, ['owner_admin'])) {
    return (
      <>
        <PageHeader title="זיכויים" />
        <Card>
          <p className="text-sm text-muted">רשימת הזיכויים פתוחה להנהלה בלבד.</p>
        </Card>
      </>
    );
  }

  try {
    const page = await listCreditNotes(serverApiClient(), {
      cursor: query.cursor ?? null,
      limit: PAGE_SIZE,
    });

    const columns: readonly Column<CreditNoteSummary>[] = [
      { header: 'הונפק', cell: (note) => formatInstant(note.issued_at) },
      {
        header: 'לקוח · סניף',
        cell: (note) => (
          <RowLink
            href={`/finance/sites/${note.site_id}`}
            label={`${note.customer_name} · ${note.site_name}`}
          />
        ),
      },
      { header: 'סכום', cell: (note) => formatMoney(note.amount) },
      { header: 'סיבה', cell: (note) => note.reason },
      {
        header: 'כנגד',
        cell: (note) =>
          note.related_charge_id === null ? (
            <Badge label="זיכוי כללי" />
          ) : (
            <RowLink
              href={`/finance/sites/${note.site_id}/${note.related_charge_id}`}
              label="החיוב המזוכה"
            />
          ),
      },
      { header: 'הונפק על ידי', cell: (note) => note.issued_by_name ?? '—' },
    ];

    return (
      <>
        <PageHeader
          title="זיכויים"
          description="כל הזיכויים שהונפקו, החדשים ראשונים — כולל זיכויים כלליים שאינם קשורים לחיוב. הנפקת זיכוי נעשית מעמוד החיוב או מכספי הסניף."
          backHref="/finance"
          backLabel="חזרה לכספים"
        />

        <DataTable
          columns={columns}
          rows={page.items}
          rowKey={(note) => note.id}
          empty="עוד לא הונפקו זיכויים."
        />

        {(page.next_cursor !== null || query.cursor !== undefined) && (
          <div className="mt-3 flex flex-wrap gap-4 text-sm">
            {query.cursor !== undefined && <RowLink href={hereHref()} label="חזרה לחדשים" />}
            {page.next_cursor !== null && (
              <RowLink href={hereHref(page.next_cursor)} label="לזיכויים ישנים יותר" />
            )}
          </div>
        )}
      </>
    );
  } catch (caught) {
    return <ErrorPanel error={caught} />;
  }
}
