import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  BottomSheet,
  Button,
  Card,
  ConfirmDialog,
  Empty,
  ErrorPanel,
  ListRow,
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
  /** The change whose detail sheet is open, by its queue row id. */
  const [detailId, setDetailId] = useState<string | null>(null);
  /**
   * The sign-out conversation, one step at a time (DECISIONS.md §23), in the
   * app's own dialogs rather than the system's Alert (round 2b item 5):
   * `clean` when nothing waits, `unsent` when something does — keeping is one
   * tap, discarding opens `discard`, the second explicit confirmation, and
   * only that step's confirm ever throws unsent work away.
   */
  const [signOutStep, setSignOutStep] = useState<{
    kind: 'clean' | 'unsent' | 'discard';
    everywhere: boolean;
    unsent: number;
  } | null>(null);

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
        setError('השליחה נכשלה. נסו שוב.');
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

  // Working Hebrew (round 2c part ד.11): "שינוי סטטוס ביקור: בביצוע" — a
  // colon before the state's own name, never "ל־בביצוע".
  const describe = (operation: QueuedOperation): string => {
    if (operation.kind === 'ticket_status') {
      return `שינוי סטטוס קריאה: ${labelFor(TICKET_STATUS_LABELS, operation.status)}`;
    }
    if (operation.kind === 'visit_status') {
      return `שינוי סטטוס ביקור: ${labelFor(VISIT_STATUS_LABELS, operation.status)}`;
    }
    // A checklist entry says how much was filled in rather than naming every
    // item: the queue screen is a list of what is waiting, not a form.
    const marked = Object.keys(operation.results).length;
    return `בדיקות תחזוקה — ${String(marked)} פריטים`;
  };

  /** What the change is about, for the row's context line. */
  const subjectOf = (entity: string): string =>
    entity === 'ticket' ? 'קריאה' : entity === 'visit' ? 'ביקור' : 'בדיקות תחזוקה בביקור';

  const nothingWaiting = changes.length === 0 && photos.length === 0 && conflicts.length === 0;
  const unsent = changes.length + photos.length;
  const detail = detailId === null ? null : (changes.find((c) => c.id === detailId) ?? null);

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
    void (async () => {
      if (online && unsent > 0) await syncNow().catch(() => null);
      const decision = decideSignOut(await unsentCount());

      if (decision.kind === 'sign_out') {
        setSignOutStep({ kind: 'clean', everywhere, unsent: 0 });
        return;
      }
      setSignOutStep({ kind: 'unsent', everywhere, unsent: decision.unsent });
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
        label={busy ? 'שולח…' : 'שליחה עכשיו'}
        onPress={retryAll}
        disabled={busy || !online}
      />

      {nothingWaiting ? <Empty label="הכול נשלח. אין פריטים ממתינים." /> : null}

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
          {/* One compact row per stuck item (round 2c part ד.11): the action
              in working Hebrew, what it is about, the device's time, the tag.
              The row opens the item's detail; nothing about the queue itself
              changed. */}
          {[...changes]
            .sort((left, right) =>
              left.status === right.status ? 0 : left.status === 'failed' ? -1 : 1,
            )
            .map((change) => (
              <ListRow
                key={change.id}
                title={describe(change.operation)}
                badge={change.status === 'failed' ? 'דורש טיפול' : 'ממתין'}
                badgeTone={change.status === 'failed' ? 'cancelled' : 'planned'}
                line2={subjectOf(change.entity)}
                line3={`נרשם במכשיר ${formatInstant(change.clientTimestamp)}`}
                onPress={() => {
                  setDetailId(change.id);
                }}
              />
            ))}
        </>
      )}

      {photos.length === 0 ? null : (
        <>
          <SectionTitle>תמונות</SectionTitle>
          {photos.map((photo) => (
            <ListRow
              key={photo.id}
              title="תיעוד לקריאה"
              badge={photo.status === 'failed' ? 'דורש טיפול' : 'ממתין להעלאה'}
              badgeTone={photo.status === 'failed' ? 'cancelled' : 'planned'}
              line2={
                photo.lastError === null
                  ? `${String(photo.attempts)} ניסיונות`
                  : `${String(photo.attempts)} ניסיונות · ${photo.lastError}`
              }
              line3={`צולם ${formatInstant(photo.clientTimestamp)}`}
            />
          ))}
        </>
      )}

      {/* The item's detail, per the template: what it is, when, how many
          attempts, the server's own words — and for a refused item the two
          decisions, retrying and discarding, the latter only from here. */}
      {detail === null ? null : (
        <BottomSheet
          visible
          title={describe(detail.operation)}
          explanation="הפריט כפי שנשמר במכשיר. שינוי שנדחה ממתין להחלטה שלכם — שליחה מחדש או ביטול."
          submitLabel={detail.status === 'failed' ? 'נסו שוב' : 'שליחה עכשיו'}
          cancelLabel="חזרה לרשימה"
          busy={busy}
          onSubmit={() => {
            setDetailId(null);
            if (detail.status === 'failed') retryOne(detail.id);
            else retryAll();
          }}
          onClose={() => {
            setDetailId(null);
          }}
        >
          <Row label="על מה" value={subjectOf(detail.entity)} />
          <Row label="נרשם במכשיר" value={formatInstant(detail.clientTimestamp)} />
          <Row label="ניסיונות" value={String(detail.attempts)} />
          <Row label="מצב" value={detail.status === 'failed' ? 'דורש טיפול' : 'ממתין'} />
          {detail.lastError === null ? null : <Text style={styles.error}>{detail.lastError}</Text>}
          {detail.status === 'failed' ? (
            <Button
              label="ביטול השינוי"
              tone="danger"
              onPress={() => {
                setDetailId(null);
                discard(detail.id);
              }}
              disabled={busy}
            />
          ) : null}
        </BottomSheet>
      )}

      <SectionTitle>המכשיר</SectionTitle>
      {unsent > 0 ? (
        <Note>
          יש פריטים שטרם נשלחו. שלחו אותם לפני יציאה — יציאה מוחקת את הנתונים המקומיים, כולל מה
          שממתין לשליחה.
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

      {/* Step one, nothing waiting: leaving only wipes the local copies. */}
      <ConfirmDialog
        visible={signOutStep?.kind === 'clean'}
        title={signOutStep?.everywhere === true ? 'יציאה מכל המכשירים' : 'יציאה'}
        message="אין פריטים שממתינים לשליחה. הנתונים המקומיים יימחקו מהמכשיר."
        confirmLabel={signOutStep?.everywhere === true ? 'יציאה מכל המכשירים' : 'יציאה'}
        onConfirm={() => {
          const everywhere = signOutStep?.everywhere === true;
          setSignOutStep(null);
          void endSession({ everywhere, discardUnsent: false });
        }}
        onCancel={() => {
          setSignOutStep(null);
        }}
      />

      {/* Step one, unsent work: keeping it sealed on the phone is the plain
          way out; discarding only opens the second step. */}
      <ConfirmDialog
        visible={signOutStep?.kind === 'unsent'}
        title={signOutStep?.everywhere === true ? 'יציאה מכל המכשירים' : 'יציאה'}
        message={signOutStep === null ? '' : unsentSignOutWarning(signOutStep.unsent)}
        confirmLabel="יציאה ושמירה במכשיר"
        onConfirm={() => {
          const everywhere = signOutStep?.everywhere === true;
          setSignOutStep(null);
          void endSession({ everywhere, discardUnsent: false });
        }}
        onCancel={() => {
          setSignOutStep(null);
        }}
      >
        <Button
          label="מחיקה ויציאה"
          tone="danger"
          onPress={() => {
            setSignOutStep((step) => (step === null ? null : { ...step, kind: 'discard' }));
          }}
        />
      </ConfirmDialog>

      {/* Step two: the second explicit confirmation (DECISIONS.md §23) — only
          this confirm discards unsent work. */}
      <ConfirmDialog
        visible={signOutStep?.kind === 'discard'}
        title="מחיקת עבודה שלא נשלחה"
        message={signOutStep === null ? '' : discardConfirmation(signOutStep.unsent)}
        confirmLabel="מחיקה ויציאה"
        tone="danger"
        onConfirm={() => {
          const everywhere = signOutStep?.everywhere === true;
          setSignOutStep(null);
          void endSession({ everywhere, discardUnsent: true });
        }}
        onCancel={() => {
          setSignOutStep(null);
        }}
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
