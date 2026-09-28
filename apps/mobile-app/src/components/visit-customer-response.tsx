import { StyleSheet, Text } from 'react-native';

import type { VisitCustomerResponse } from '@argaman/api-client';
import { visitAnswerSummary } from '@argaman/client-core';
import { Card, Row, SectionTitle, formatInstant, formatIsoDate } from '@argaman/mobile-core';

import { fieldProfile, nativeFonts } from '@argaman/design-tokens';

const T = fieldProfile.text;

/**
 * The customer's latest answer to a visit, read-only, on the staff visit
 * screen (owner instruction, round 2a item 8, 2026-09-29): what was asked,
 * by whom and when, so the office sees it before it calls back. A request
 * moves nothing; the office decides.
 */
export function VisitCustomerResponseBlock({ response }: { response: VisitCustomerResponse }) {
  return (
    <>
      <SectionTitle>תשובת הלקוח</SectionTitle>
      <Card variant={response.action === 'request_change' ? 'accent' : 'plain'}>
        <Text style={styles.title}>{visitAnswerSummary(response, 'staff', formatIsoDate)}</Text>
        {response.action === 'request_change' ? (
          <Row
            label="מועד מבוקש"
            value={response.requested_date === null ? '—' : formatIsoDate(response.requested_date)}
          />
        ) : null}
        <Row label="הערת הלקוח" value={response.note ?? '—'} />
        <Row label="נשלחה" value={formatInstant(response.responded_at)} />
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
});
