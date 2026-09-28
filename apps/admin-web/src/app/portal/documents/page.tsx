import { listPortalDocuments } from '@argaman/api-client';
import type { PortalDocument } from '@argaman/api-client';
import {
  PORTAL_DOCUMENT_KIND_LABELS,
  isAccountOwner,
  portalDocumentHref,
} from '@argaman/client-core';

import {
  Badge,
  DataTable,
  ErrorPanel,
  FilterTabs,
  Note,
  PageHeader,
  RowLink,
  Section,
} from '@/components/ui';
import type { Column } from '@/components/ui';
import { serverApiClient } from '@/lib/api';
import { formatDate, formatMoney } from '@/lib/format';
import { currentCustomer } from '@/lib/portal';

export const dynamic = 'force-dynamic';

/**
 * "מסמכים" — every document of the customer's sites, newest first, a page at
 * a time (owner instruction, round 2a item 8b, 2026-09-29).
 *
 * A document here is a record the portal already shows, listed together: a
 * completed visit (its report), and for the account owner a charge and a
 * payment. There is no file behind any of them — the system issues charges,
 * not tax invoices — so each row opens the record's own page.
 */

const PAGE_SIZE = 50;

function documentsHref(cursor?: string | null): string {
  return cursor == null
    ? '/portal/documents'
    : `/portal/documents?cursor=${encodeURIComponent(cursor)}`;
}

export default async function PortalDocumentsPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const params = await searchParams;
  const customer = await currentCustomer();
  const mayReadMoney = customer !== null && isAccountOwner(customer);

  let documents: PortalDocument[];
  let nextCursor: string | null;
  try {
    const page = await listPortalDocuments(serverApiClient(), {
      cursor: params.cursor ?? null,
      limit: PAGE_SIZE,
    });
    documents = page.items;
    nextCursor = page.meta.next_cursor ?? null;
  } catch (error) {
    return <ErrorPanel error={error} />;
  }

  const columns: readonly Column<PortalDocument>[] = [
    { header: 'תאריך', cell: (document) => formatDate(document.date) },
    {
      header: 'סוג',
      cell: (document) => <Badge label={PORTAL_DOCUMENT_KIND_LABELS[document.kind]} />,
    },
    {
      header: 'מסמך',
      cell: (document) => {
        const href = portalDocumentHref(document);
        return href === null ? document.title : <RowLink href={href} label={document.title} />;
      },
    },
    { header: 'סניף', cell: (document) => document.site_name },
    {
      header: 'סכום',
      cell: (document) => (document.amount === undefined ? '—' : formatMoney(document.amount)),
      numeric: true,
    },
  ];

  return (
    <>
      <PageHeader
        title="מסמכים"
        description={
          mayReadMoney
            ? 'דוחות ביקור, חיובים ותשלומים של הסניפים שלכם, מהחדש לישן.'
            : 'דוחות הביקור של הסניפים שלכם, מהחדש לישן.'
        }
        backHref="/portal"
        backLabel="חזרה לעמוד הראשי"
      />

      <DataTable
        columns={columns}
        rows={documents}
        rowKey={(document) => `${document.kind}-${document.id}`}
        empty="אין עדיין מסמכים להצגה."
      />

      {(nextCursor !== null || params.cursor !== undefined) && (
        <FilterTabs
          options={[
            ...(params.cursor !== undefined
              ? [{ href: documentsHref(), label: 'חזרה לחדשים', active: false }]
              : []),
            ...(nextCursor !== null
              ? [{ href: documentsHref(nextCursor), label: 'למסמכים ישנים יותר', active: false }]
              : []),
          ]}
        />
      )}

      {!mayReadMoney && (
        <Section>
          <Note>חיובים ותשלומים פתוחים לבעל החשבון הראשי בארגון שלכם.</Note>
        </Section>
      )}
    </>
  );
}
