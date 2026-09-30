import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { createOverage } from '@argaman/api-client';
import {
  OVERAGE_FORM_EXPLANATION,
  OVERAGE_NEEDS_CONNECTION,
  canRaiseOverage,
  describeRaisedOverage,
  readOverageDraft,
} from '@argaman/client-core';
import type { OverageSourceRef } from '@argaman/client-core';
import {
  ActionRow,
  BottomSheet,
  Button,
  Chip,
  ErrorPanel,
  Field,
  Note,
  NumberField,
  SectionTitle,
  displayMessage,
  errorReference,
  newClientChangeId,
  normaliseAmount,
  useSession,
} from '@argaman/mobile-core';

import { useOffline } from '@/lib/offline';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * "Report extra time", on the work it was spent on.
 *
 * Online only, and deliberately not through the offline queue:
 * OFFLINE_SYNC_SPEC.md section 1 puts requesting a customer's approval out of
 * offline scope, because the request has to reach the account owner while the
 * work is still happening. Without a connection the form says so instead of
 * accepting something it cannot deliver.
 *
 * Offered only to someone `canRaiseOverage` allows; the server checks again,
 * including that the work is theirs. The change id lives until a success, so
 * pressing the button again after a timeout is the same request, not a second
 * overage.
 */
export function RaiseOverage({
  source,
  isOwnWork,
  entry = 'button',
}: {
  source: OverageSourceRef;
  isOwnWork: boolean;
  /**
   * How the closed form presents itself: the field screens' secondary button,
   * or the entity template's row under "עוד פעולות" with the round's name for
   * it — "בקשה לזמן נוסף" (round 2b item 10). Either way the same form, the
   * same request.
   */
  entry?: 'button' | 'row';
}) {
  const { api, actor } = useSession();
  const { online } = useOffline();

  const [open, setOpen] = useState(false);
  const [minutes, setMinutes] = useState('');
  const [cost, setCost] = useState('');
  const [reason, setReason] = useState('');
  const [emergencyProceed, setEmergencyProceed] = useState(false);
  const [changeId, setChangeId] = useState(() => newClientChangeId());
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!canRaiseOverage(actor, { isOwnWork })) return null;

  const submit = () => {
    if (busy) return;
    setProblem(null);
    setError(null);
    setReference(null);
    setResult(null);

    const read = readOverageDraft(
      source,
      { minutes, cost: normaliseAmount(cost), reason, emergencyProceed },
      changeId,
    );
    if (!read.ok) {
      setProblem(read.message);
      return;
    }

    setBusy(true);
    createOverage(api, read.body, { idempotencyKey: changeId })
      .then((overage) => {
        setResult(describeRaisedOverage(overage));
        setMinutes('');
        setCost('');
        setReason('');
        setEmergencyProceed(false);
        setChangeId(newClientChangeId());
        setOpen(false);
      })
      .catch((thrown: unknown) => {
        setError(displayMessage(thrown));
        setReference(errorReference(thrown));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const fields = (
    <>
      <NumberField
        label="זמן נוסף (דקות)"
        kind="integer"
        value={minutes}
        onChangeText={setMinutes}
        editable={!busy}
        maxLength={4}
      />
      <NumberField
        label="עלות מוערכת (₪, לפני מע״מ)"
        kind="decimal"
        value={cost}
        onChangeText={setCost}
        editable={!busy}
        placeholder="300.00"
        maxLength={13}
      />
      <Field
        label="סיבת הבקשה"
        value={reason}
        onChangeText={setReason}
        multiline
        editable={!busy}
        maxLength={2000}
      />
      <Chip
        role="button"
        label="העבודה נמשכה לפני אישור כי לא היה בטוח לעצור"
        active={emergencyProceed}
        onPress={() => setEmergencyProceed((current) => !current)}
        disabled={busy}
      />
      {problem === null ? null : <ErrorPanel message={problem} />}
      {error === null ? null : <ErrorPanel message={error} reference={reference} />}
    </>
  );

  return (
    <View style={styles.section}>
      {entry === 'row' ? null : <SectionTitle>בקשה לזמן נוסף</SectionTitle>}
      {result === null ? null : <Text style={styles.result}>{result}</Text>}

      {!online ? (
        <Note>{OVERAGE_NEEDS_CONNECTION}</Note>
      ) : entry === 'row' ? (
        /* The entity template's shape (round 2c): the row opens the one form
           in a bottom sheet, and the sheet's submit names the act. */
        <>
          <ActionRow
            title="בקשה לזמן נוסף"
            explanation="מעבר לשעות המסלול · הלקוח מאשר לפני"
            onPress={() => setOpen(true)}
          />
          <BottomSheet
            visible={open}
            title="בקשה לזמן נוסף"
            explanation={OVERAGE_FORM_EXPLANATION}
            submitLabel="שליחת הבקשה"
            cancelLabel="חזרה למסך"
            busy={busy}
            onSubmit={submit}
            onClose={() => setOpen(false)}
          >
            {fields}
          </BottomSheet>
        </>
      ) : !open ? (
        <Button label="בקשת זמן נוסף" tone="secondary" onPress={() => setOpen(true)} />
      ) : (
        <>
          <Note>{OVERAGE_FORM_EXPLANATION}</Note>
          {fields}
          <Button label={busy ? 'שולח…' : 'שליחת הבקשה'} onPress={submit} disabled={busy} />
          <Button label="ביטול" tone="secondary" onPress={() => setOpen(false)} disabled={busy} />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 10 },
  result: { fontSize: T.help, textAlign: 'right', color: palette.successText },
});
