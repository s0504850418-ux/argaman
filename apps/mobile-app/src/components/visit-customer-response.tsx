import { useState } from 'react';
import { StyleSheet, Text } from 'react-native';

import type { VisitCustomerResponse } from '@argaman/api-client';
import { visitAnswerSummary, visitResolutionSummary } from '@argaman/client-core';
import {
  Button,
  Card,
  ConfirmDialog,
  Field,
  Row,
  SectionTitle,
  formatInstant,
  formatIsoDate,
} from '@argaman/mobile-core';

import { fieldProfile, nativeFonts } from '@argaman/design-tokens';

const T = fieldProfile.text;

/**
 * The customer's latest answer to a visit on the staff visit screen (owner
 * instruction, round 2a item 8, 2026-09-29): what was asked, by whom and
 * when, so the office sees it before it calls back. A request moves nothing;
 * the office decides.
 *
 * Round 2b item 8 adds the office's own act: "טופל" marks the open change
 * request handled, with an optional note the portal shows the customer. The
 * button is offered only while the latest answer is an unresolved change
 * request and the screen supplied `onResolve`; once resolved, the mark is
 * shown instead — who, when and the note.
 */
export function VisitCustomerResponseBlock({
  response,
  onResolve,
  busy = false,
}: {
  response: VisitCustomerResponse;
  /** Marks the request handled; offered only when given. */
  onResolve?: (note: string | null) => void;
  busy?: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const [note, setNote] = useState('');

  const resolution = response.resolution ?? null;
  const openRequest = response.action === 'request_change' && resolution === null;

  return (
    <>
      <SectionTitle>תשובת הלקוח</SectionTitle>
      <Card variant={openRequest ? 'accent' : 'plain'}>
        <Text style={styles.title}>{visitAnswerSummary(response, 'staff', formatIsoDate)}</Text>
        {response.action === 'request_change' ? (
          <Row
            label="מועד מבוקש"
            value={response.requested_date === null ? '—' : formatIsoDate(response.requested_date)}
          />
        ) : null}
        <Row label="הערת הלקוח" value={response.note ?? '—'} />
        <Row label="נשלחה" value={formatInstant(response.responded_at)} />
        {resolution === null ? null : (
          <>
            <Text style={styles.resolved}>{visitResolutionSummary(resolution, 'staff')}</Text>
            <Row label="מתי" value={formatInstant(resolution.resolved_at)} />
            <Row label="הערת המשרד" value={resolution.note ?? '—'} />
          </>
        )}
        {openRequest && onResolve !== undefined ? (
          <Button
            label="טופל"
            onPress={() => {
              setConfirming(true);
            }}
            disabled={busy}
          />
        ) : null}
      </Card>

      {onResolve === undefined ? null : (
        <ConfirmDialog
          visible={confirming}
          title="סימון הבקשה כטופלה"
          message="הבקשה תרד מרשימת הבקשות, והלקוח יראה באזור האישי שהמשרד טיפל בה. ההערה, אם תיכתב, תוצג ללקוח."
          confirmLabel="טופל"
          busy={busy}
          onConfirm={() => {
            setConfirming(false);
            const trimmed = note.trim();
            onResolve(trimmed === '' ? null : trimmed);
          }}
          onCancel={() => {
            setConfirming(false);
          }}
        >
          <Field
            label="הערה ללקוח (לא חובה)"
            value={note}
            onChangeText={setNote}
            multiline
            editable={!busy}
            maxLength={2000}
          />
        </ConfirmDialog>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  resolved: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
});
