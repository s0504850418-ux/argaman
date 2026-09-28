import { useCallback, useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text } from 'react-native';

import {
  Badge,
  Button,
  Card,
  Empty,
  ErrorPanel,
  Note,
  Row,
  SectionTitle,
  formatInstant,
} from '@argaman/mobile-core';
import {
  decideSignOut,
  discardConfirmation,
  dropChange,
  keepChange,
  unsentSignOutWarning,
} from '@argaman/offline-core';
import type { ConflictRecord, QueuedOperation } from '@argaman/offline-core';
import { TICKET_STATUS_LABELS, VISIT_STATUS_LABELS, labelFor } from '@argaman/shared-types';

import { useOffline } from '@/lib/offline';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * What has not finished travelling yet.
 *
 * OFFLINE_SYNC_SPEC.md §8 requires this screen: a list of pending and failed
 * items with retry controls, for when automatic retry has exhausted its backoff
 * and needs a manual nudge. A technician who closed a job needs to be able to
 * check that it actually left the device rather than assume it.
 *
 * Failed items sit at the top, because those are the ones that will not resolve
 * on their own.
 */
export default function SyncStatusScreen() {
  const {
    changes,
    photos,
    summary,
    online,
    degraded,
    store,
    syncNow,
    refresh,
    unsentCount,
    endSession,
  } = useOffline();

  const [conflicts, setConflicts] = useState<ConflictRecord[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadConflicts = useCallback(async () => {
    if (store === null) return;
    // Only the ones still waiting for a decision; a decided conflict stays in
    // the log (§5) but no longer asks for attention.
    setConflicts((await store.listConflicts()).filter((conflict) => !conflict.acknowledged));
  }, [store]);

  useEffect(() => {
    void loadConflicts();
  }, [loadConflicts, changes]);

  const retryAll = () => {
    if (busy || store === null) return;
    setBusy(true);
    setError(null);

    void (async () => {
      try {
        // A manual nudge clears the backoff, which is the whole point of the
        // control: the policy is there to pace an automatic retry, not to make
        // a technician wait when they are standing in coverage.
        for (const change of changes) {
          if (change.status !== 'failed') {
            await store.updateChange(change.id, { nextAttemptAt: null });
          }
        }
        for (const photo of photos) {
          if (photo.status !== 'failed') {
            await store.updatePhoto(photo.id, { nextAttemptAt: null });
          }
        }
        await syncNow();
        await loadConflicts();
      } catch {
        setError('הסנכרון נכשל. נסו שוב.');
      } finally {
        setBusy(false);
      }
    })();
  };

  /**
   * Retries one refused item.
   *
   * A conflicted or rejected change is put back as pending, which is the only
   * honest "try again": the technician has read what went wrong and decided
   * their change still stands. A conflicted one goes back against the version
   * they were shown (`keepChange`, `@argaman/offline-core`) — sent against its
   * old base it was the same conflict for ever — and the server judges it
   * afresh, refusing again if it should.
   */
  const retryOne = (id: string) => {
    if (busy || store === null) return;
    setBusy(true);

    void (async () => {
      try {
        await keepChange(store, id);
        await refresh();
        await syncNow();
        await loadConflicts();
      } finally {
        setBusy(false);
      }
    })();
  };

  const discard = (id: string) => {
    if (busy || store === null) return;
    setBusy(true);
    void (async () => {
      try {
        // Settles the conflict it caused, too: a dropped change is not unsent
        // work, and is not handed to the office.
        await dropChange(store, id);
        await refresh();
        await loadConflicts();
      } finally {
        setBusy(false);
      }
    })();
  };

  const describe = (operation: QueuedOperation): string => {
    if (operation.kind === 'ticket_status') {
      return `שינוי סטטוס קריאה ל־${labelFor(TICKET_STATUS_LABELS, operation.status)}`;
    }
    if (operation.kind === 'visit_status') {
      return `שינוי סטטוס ביקור ל־${labelFor(VISIT_STATUS_LABELS, operation.status)}`;
    }
    // A checklist entry says how much was filled in rather than naming every
    // item: the queue screen is a list of what is waiting, not a form.
    const marked = Object.keys(operation.results).length;
    return `רשימת בדיקה — ${String(marked)} פריטים`;
  };

  const nothingWaiting = changes.length === 0 && photos.length === 0 && conflicts.length === 0;
  const unsent = changes.length + photos.length;

  /**
   * Leaving the device (`OFFLINE_SYNC_SPEC.md` §7, QA finding M5).
   *
   * With a network the queue is sent first. Whatever is still unsent is then
   * the technician's to decide about, before they tap rather than afterwards:
   * keep it sealed on the phone — it resumes when they sign in again, and goes
   * to the office if somebody else signs in here — or delete it, which asks a
   * second time. Nothing unsent is ever removed by signing out alone. The
   * cached days leave with the person either way (§2).
   */
  const confirmSignOut = (everywhere: boolean) => {
    const title = everywhere ? 'יציאה מכל המכשירים' : 'יציאה';
    void (async () => {
      if (online && unsent > 0) await syncNow().catch(() => null);
      const decision = decideSignOut(await unsentCount());

      if (decision.kind === 'sign_out') {
        Alert.alert(title, 'אין פריטים שממתינים לשליחה. הנתונים המקומיים יימחקו מהמכשיר.', [
          { text: 'חזרה', style: 'cancel' },
          {
            text: 'יציאה',
            onPress: () => {
              void endSession({ everywhere, discardUnsent: false });
            },
          },
        ]);
        return;
      }

      Alert.alert(title, unsentSignOutWarning(decision.unsent), [
        { text: 'חזרה', style: 'cancel' },
        {
          text: 'יציאה ושמירה במכשיר',
          onPress: () => {
            void endSession({ everywhere, discardUnsent: false });
          },
        },
        {
          text: 'מחיקה ויציאה',
          style: 'destructive',
          onPress: () => {
            Alert.alert('מחיקת עבודה שלא נשלחה', discardConfirmation(decision.unsent), [
              { text: 'חזרה', style: 'cancel' },
              {
                text: 'מחיקה ויציאה',
                style: 'destructive',
                onPress: () => {
                  void endSession({ everywhere, discardUnsent: true });
                },
              },
            ]);
          },
        },
      ]);
    })();
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Card>
        <Row label="חיבור" value={online ? 'מחובר' : 'לא מחובר'} />
        <Row label="ממתינים לשליחה" value={String(summary.pendingChanges)} />
        <Row label="תמונות בהמתנה" value={String(summary.pendingPhotos)} />
        <Row label="דורשים טיפול" value={String(summary.failed)} />
      </Card>

      {degraded ? (
        <ErrorPanel message="האחסון המוצפן אינו זמין במכשיר זה. נתונים נשמרים עד לסגירת האפליקציה בלבד." />
      ) : null}
      {error === null ? null : <ErrorPanel message={error} />}

      <Button
        label={busy ? 'מסנכרן…' : 'סנכרון עכשיו'}
        onPress={retryAll}
        disabled={busy || !online}
      />

      {nothingWaiting ? <Empty label="הכול מסונכרן. אין פריטים ממתינים." /> : null}

      {conflicts.length === 0 ? null : (
        <>
          <SectionTitle>התנגשויות</SectionTitle>
          {conflicts.map((conflict) => (
            <Card key={conflict.id}>
              <Text style={styles.title}>{describe(conflict.attemptedOperation)}</Text>
              <Text style={styles.body}>
                הפריט עודכן במקום אחר בזמן שהייתם מנותקים. השינוי שלכם לא הוחל.
              </Text>
              <Row label="במערכת כעת" value={serverStatus(conflict.serverState) ?? 'לא ידוע'} />
              <Row label="זוהה" value={formatInstant(conflict.detectedAt)} />
            </Card>
          ))}
        </>
      )}

      {changes.length === 0 ? null : (
        <>
          <SectionTitle>שינויים</SectionTitle>
          {[...changes]
            .sort((left, right) =>
              left.status === right.status ? 0 : left.status === 'failed' ? -1 : 1,
            )
            .map((change) => (
              <Card key={change.id}>
                <Text style={styles.title}>{describe(change.operation)}</Text>
                <Badge label={change.status === 'failed' ? 'דורש טיפול' : 'ממתין'} />
                <Row label="נוצר" value={formatInstant(change.clientTimestamp)} />
                <Row label="ניסיונות" value={String(change.attempts)} />
                {change.lastError === null ? null : (
                  <Text style={styles.error}>{change.lastError}</Text>
                )}
                {change.status === 'failed' ? (
                  <>
                    <Button
                      label="נסו שוב"
                      tone="secondary"
                      onPress={() => retryOne(change.id)}
                      disabled={busy}
                    />
                    {/* Discarding is a decision, never something that happens
                        on its own — and only a person who has read the reason
                        gets to make it. */}
                    <Button
                      label="ביטול השינוי"
                      tone="danger"
                      onPress={() => discard(change.id)}
                      disabled={busy}
                    />
                  </>
                ) : null}
              </Card>
            ))}
        </>
      )}

      {photos.length === 0 ? null : (
        <>
          <SectionTitle>תמונות</SectionTitle>
          {photos.map((photo) => (
            <Card key={photo.id}>
              <Text style={styles.title}>תיעוד לקריאה</Text>
              <Badge label={photo.status === 'failed' ? 'דורש טיפול' : 'ממתין להעלאה'} />
              <Row label="צולם" value={formatInstant(photo.clientTimestamp)} />
              <Row label="ניסיונות" value={String(photo.attempts)} />
              {photo.lastError === null ? null : (
                <Text style={styles.error}>{photo.lastError}</Text>
              )}
            </Card>
          ))}
        </>
      )}

      <SectionTitle>המכשיר</SectionTitle>
      {unsent > 0 ? (
        <Note>
          יש פריטים שטרם נשלחו. סנכרנו לפני יציאה — יציאה מוחקת את הנתונים המקומיים, כולל מה שממתין
          לשליחה.
        </Note>
      ) : (
        <Note>יציאה מוחקת את הנתונים המקומיים מהמכשיר.</Note>
      )}
      <Button
        label="יציאה"
        tone="secondary"
        onPress={() => {
          confirmSignOut(false);
        }}
        disabled={busy}
      />
      <Button
        label="יציאה מכל המכשירים"
        tone="danger"
        onPress={() => {
          confirmSignOut(true);
        }}
        disabled={busy}
      />
    </ScrollView>
  );
}

function serverStatus(state: unknown): string | null {
  if (typeof state !== 'object' || state === null) return null;
  const status = (state as { status?: unknown }).status;
  if (typeof status !== 'string') return null;
  return labelFor({ ...TICKET_STATUS_LABELS, ...VISIT_STATUS_LABELS }, status);
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  body: { fontSize: T.help, textAlign: 'right', opacity: 0.8 },
  error: { fontSize: T.help, textAlign: 'right', color: palette.errText },
});
