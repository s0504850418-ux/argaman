import type { PortalDocument } from '@argaman/api-client';
import { PORTAL_DOCUMENT_KIND_LABELS, portalDocumentHref } from '@argaman/client-core';
import { ListRow, formatIsoDate, formatMoney } from '@argaman/mobile-core';

/**
 * One row of "מסמכים" (owner instruction, round 2a item 8b, 2026-09-29): its
 * kind, what it is, when, where, and the amount on money. It opens the
 * record's own screen — a visit, or a charge under its site — and is not
 * pressable when there is nowhere to go. A compact row, not a card
 * (round 2c principle 1).
 */
export function PortalDocumentCard({
  document,
  onOpen,
}: {
  document: PortalDocument;
  onOpen: (href: string) => void;
}) {
  const href = portalDocumentHref(document);
  const when = formatIsoDate(document.date);
  return (
    <ListRow
      title={document.title}
      badge={PORTAL_DOCUMENT_KIND_LABELS[document.kind]}
      line2={document.amount === undefined ? when : `${when} · ${formatMoney(document.amount)}`}
      line3={document.site_name}
      {...(href === null ? {} : { onPress: () => onOpen(href) })}
    />
  );
}
