import { StyleSheet, Text } from 'react-native';

import type { PortalDocument } from '@argaman/api-client';
import { PORTAL_DOCUMENT_KIND_LABELS, portalDocumentHref } from '@argaman/client-core';
import { Badge, Card, Row, formatIsoDate, formatMoney } from '@argaman/mobile-core';

import { nativeFonts, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;

/**
 * One row of "מסמכים" (owner instruction, round 2a item 8b, 2026-09-29): its
 * kind, what it is, when, where, and the amount on money. It opens the
 * record's own screen — a visit, or a charge under its site — and is not
 * pressable when there is nowhere to go.
 */
export function PortalDocumentCard({
  document,
  onOpen,
}: {
  document: PortalDocument;
  onOpen: (href: string) => void;
}) {
  const href = portalDocumentHref(document);
  return (
    <Card {...(href === null ? {} : { onPress: () => onOpen(href) })}>
      <Text style={styles.title}>{document.title}</Text>
      <Row label="תאריך" value={formatIsoDate(document.date)} />
      <Row label="סניף" value={document.site_name} />
      {document.amount === undefined ? null : (
        <Row label="סכום" value={formatMoney(document.amount)} />
      )}
      <Badge label={PORTAL_DOCUMENT_KIND_LABELS[document.kind]} />
    </Card>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
});
