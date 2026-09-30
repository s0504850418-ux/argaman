import { useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { getTicket, listTicketAttachments } from '@argaman/api-client';
import { evaluateTicketTransition } from '@argaman/business-rules';
import { recordKey, ticketFromDays, withQueuedTicket } from '@argaman/offline-core';
import type { FieldTicket } from '@argaman/offline-core';
import {
  Badge,
  BottomSheet,
  Button,
  Card,
  ErrorPanel,
  Loading,
  Note,
  Row,
  SavedFlash,
  SectionTitle,
  displayMessage,
  errorReference,
  formatInstant,
  formatIsoDateLong,
  newClientChangeId,
  useSavedFlash,
  useSession,
} from '@argaman/mobile-core';
import {
  ATTACHMENT_TAG_LABELS,
  TICKET_PRIORITY_LABELS,
  TICKET_STATUS_LABELS,
  UPLOAD_STATUS_LABELS,
  labelFor,
} from '@argaman/shared-types';
import type { IsoDate } from '@argaman/shared-types';

import { RaiseOverage } from '@/components/raise-overage';
import { SurchargesBlock, TicketCatalogBlock } from '@/components/catalog-work';
import { SyncBanner } from '@/components/sync-banner';
import { useFieldRead } from '@/lib/field-read';
import { useOffline } from '@/lib/offline';
import { capturePhoto, pickPhoto, preparePhoto } from '@/lib/photos';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One repair item, as the technician works it (round 2c part ד.7).
 *
 * Exactly two actions once the treatment has started, each named for itself:
 * "הושלם" opens the documentation step — photographs (camera or gallery, any
 * number, through the existing photo queue) and/or a closing note — and its
 * "סגירת הפריט" is enabled only when at least one of the two exists (owner
 * decision 30/09: a photo OR a note is evidence enough to close). "לא הושלם"
 * asks for the reason, which is mandatory, and the item keeps its tag.
 *
 * The closing note travels with the status change itself: online it is the
 * `note` on PATCH /tickets/:id/status, offline it rides inside the queued
 * `ticket_status` operation and reaches the server when the signal returns.
 * The gate the buttons obey is the same `evaluateTicketTransition` the server
 * runs, told about the photo record and the note alike.
 *
 * With no signal it opens from the phone (owner instruction, round 2a item 0,
 * 2026-09-29): the ticket and its attachments as last read — kept by every
 * read and by the sync's prefetch — or the ticket inside the cached day, with
 * the status the phone queued laid over it and the photos it holds listed.
 * Starting, photographing and closing all work; the overage, the catalog tier
 * and a surcharge ask the office or the customer now, and say so.
 */
export default function TicketScreen() {
  const { api, actor } = useSession();
  const { engine, syncNow, refresh, photos: queuedPhotos, changes, online } = useOffline();
  const params = useLocalSearchParams<{ id: string }>();
  const ticketId = params.id;

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionReference, setActionReference] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The two closing sheets (round 2c part ד.7): which one is open, and its fields.
  const [closing, setClosing] = useState<'done' | 'incomplete' | null>(null);
  const [closureNote, setClosureNote] = useState('');
  const [incompleteReason, setIncompleteReason] = useState('');
  // "נשמר ✓" (round 2b item 3א): only after a round-trip that reached the server.
  const saved = useSavedFlash();

  const state = useFieldRead<FieldTicket>(
    recordKey.ticket(ticketId),
    async () => {
      const [ticket, attachments] = await Promise.all([
        getTicket(api, ticketId),
        listTicketAttachments(api, ticketId),
      ]);
      return {
        ticket,
        attachments,
        afterPhotoOnServer: attachments.some(
          (attachment) => attachment.tag === 'after' && attachment.upload_status !== 'failed',
        ),
      };
    },
    (store) => ticketFromDays(store, ticketId),
  );

  if (state.loading) return <Loading />;

  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={state.error ?? 'הקריאה לא נמצאה.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const { ticket, attachments, afterPhotoOnServer } = withQueuedTicket(state.data.data, changes);
  const fromPhone = state.data.source !== 'server';
  const photosOnPhone = queuedPhotos.filter((photo) => photo.ticketId === ticket.id);

  /*
   * A queued photo counts.
   *
   * The rule is that the work was photographed, not that the bytes have
   * arrived. A technician in a basement has photographed it, and the record
   * the queue will create is what the state machine asks for. A failed upload
   * does not count, because those bytes are not coming.
   */
  const hasAfterPhoto =
    attachments.some(
      (attachment) => attachment.tag === 'after' && attachment.upload_status !== 'failed',
    ) ||
    afterPhotoOnServer ||
    photosOnPhone.some((photo) => photo.tag === 'after');

  const hasClosureNote = closureNote.trim().length > 0;

  const transitionActor =
    actor?.actor_type === 'employee'
      ? { kind: 'employee' as const, role: actor.role, isAssignedToRecord: true }
      : null;

  const canMoveTo = (to: 'in_progress' | 'done' | 'incomplete'): boolean => {
    if (transitionActor === null) return false;
    return evaluateTicketTransition({
      from: ticket.status,
      to,
      actor: transitionActor,
      hasAfterPhoto,
      // The owner decision of 30/09: a non-empty closing note is evidence
      // enough, exactly as the server's evaluator reads it.
      hasClosureNote,
      incompleteReason: to === 'incomplete' ? incompleteReason || 'placeholder' : null,
      visitDate: ticket.visit_scheduled_date as IsoDate | null,
      targetVisitId: ticket.visit_id,
      now: new Date(),
    }).ok;
  };

  /**
   * Every status change goes through the queue, online or not.
   *
   * One path rather than two: a change made in a basement and a change made in
   * the office car park have to end up in the same place, and a screen that
   * branched on connectivity would have two ways to be wrong. With a signal the
   * drain runs immediately and the round trip is the same; without one, the
   * change waits, visibly.
   */
  const move = (to: 'in_progress' | 'done' | 'incomplete', reason?: string, note?: string) => {
    if (busy || engine === null) return;
    setBusy(true);
    setActionError(null);
    setActionReference(null);
    setNotice(null);

    void (async () => {
      try {
        await engine.queueChange({
          entity: 'ticket',
          entityId: ticket.id,
          operation: {
            kind: 'ticket_status',
            status: to,
            incomplete_reason: reason ?? null,
            // The closing note rides with the change itself (owner decision
            // 30/09), so it reaches the server from the queue exactly as it
            // does from a live request.
            note: note === undefined || note === '' ? null : note,
          },
          // The version this screen was rendered from. If the office moved the
          // ticket meanwhile, this conflicts rather than overwriting them.
          localBaseVersion: ticket.version,
          clientChangeId: newClientChangeId(),
        });

        const report = await syncNow();
        setIncompleteReason('');
        setClosureNote('');

        if (report !== null && report.conflicted > 0) {
          setActionError('הקריאה עודכנה במשרד בזמן שהייתם מנותקים. פרטים ב׳עבודה שממתינה לשליחה׳.');
        } else if (report !== null && report.rejected > 0) {
          setActionError('העדכון נדחה. פרטים ב׳עבודה שממתינה לשליחה׳.');
        } else if (report === null || report.applied + report.alreadyApplied === 0) {
          setNotice('העדכון נשמר במכשיר ויישלח כשתהיה רשת.');
        } else {
          // The change is on the server: say so beside the button that sent it.
          saved.flash();
        }

        await refresh();
        state.reload();
      } catch (thrown: unknown) {
        setActionError(displayMessage(thrown));
        setActionReference(errorReference(thrown));
      } finally {
        setBusy(false);
      }
    })();
  };

  /** One documentation photo, from the camera or the gallery, onto the queue. */
  const addPhoto = (source: 'camera' | 'gallery') => {
    if (busy || engine === null) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);

    void (async () => {
      try {
        const captured = source === 'camera' ? await capturePhoto() : await pickPhoto();
        if (captured.kind === 'denied') {
          setActionError(
            source === 'camera'
              ? 'אין הרשאה למצלמה. אפשרו גישה בהגדרות המכשיר.'
              : 'אין הרשאה לגלריה. אפשרו גישה בהגדרות המכשיר.',
          );
          return;
        }
        if (captured.kind === 'cancelled') return;

        const prepared = await preparePhoto(captured.uri);

        // Queued rather than uploaded here. Section 6 keeps images off the path
        // a status change takes, so a slow photo never holds up closing a job —
        // and the record it produces is what satisfies the documentation rule
        // either way.
        await engine.queuePhoto({
          ticketId: ticket.id,
          localUri: prepared.uri,
          sizeBytes: prepared.sizeBytes,
          mimeType: prepared.mimeType,
          tag: 'after',
          clientChangeId: newClientChangeId(),
        });

        const report = await syncNow();
        await refresh();
        setNotice('התמונה נשמרה.');
        // Only when the bytes actually left the phone in this round-trip.
        if (report !== null && report.photosUploaded > 0) saved.flash();
        state.reload();
      } catch (thrown: unknown) {
        setActionError(displayMessage(thrown));
      } finally {
        setBusy(false);
      }
    })();
  };

  /** "סגירת הפריט": the close, with whatever documentation was given. */
  const submitDone = () => {
    if (!hasAfterPhoto && !hasClosureNote) return;
    setClosing(null);
    move('done', undefined, closureNote.trim());
  };

  const submitIncomplete = () => {
    const reason = incompleteReason.trim();
    if (reason.length === 0) return;
    setClosing(null);
    move('incomplete', reason);
  };

  const documentationCount = attachments.length + photosOnPhone.length;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <SyncBanner />
      {fromPhone ? <Note>מוצג מהזיכרון של הטלפון.</Note> : null}
      <Text style={styles.title}>{ticket.title}</Text>
      <View style={styles.tags}>
        <Badge label={labelFor(TICKET_STATUS_LABELS, ticket.status)} />
        {ticket.carried_from_visit_id == null ? null : <Badge label="הועבר מביקור קודם" />}
      </View>

      <Card>
        <Row label="דחיפות" value={labelFor(TICKET_PRIORITY_LABELS, ticket.priority)} />
        {ticket.created_at === '' ? null : (
          <Row label="נפתחה" value={formatInstant(ticket.created_at)} />
        )}
        {ticket.visit_scheduled_date === null ? null : (
          <Row label="ביקור" value={formatIsoDateLong(ticket.visit_scheduled_date)} />
        )}
        {ticket.incomplete_reason === null ? null : (
          <Row label="סיבה" value={ticket.incomplete_reason} />
        )}
      </Card>

      {ticket.description === null || ticket.description === '' ? null : (
        <Card>
          <Text style={styles.body}>{ticket.description}</Text>
        </Card>
      )}

      {actionError === null ? null : (
        <ErrorPanel message={actionError} reference={actionReference} />
      )}
      {notice === null ? null : <Text style={styles.notice}>{notice}</Text>}
      <SavedFlash visible={saved.visible} />

      <SectionTitle>תיעוד</SectionTitle>
      {photosOnPhone.length === 0 ? null : (
        <Note>
          {photosOnPhone.length === 1
            ? 'צילום אחד שמור בטלפון ויישלח כשתהיה רשת.'
            : `${String(photosOnPhone.length)} צילומים שמורים בטלפון ויישלחו כשתהיה רשת.`}
        </Note>
      )}
      {attachments.length === 0 && photosOnPhone.length === 0 ? (
        <Text style={styles.hint}>עדיין לא צורף תיעוד.</Text>
      ) : (
        attachments.map((attachment) => (
          <Card key={attachment.id}>
            <Row label="סוג" value={labelFor(ATTACHMENT_TAG_LABELS, attachment.tag)} />
            <Row
              label="מצב העלאה"
              value={labelFor(UPLOAD_STATUS_LABELS, attachment.upload_status)}
            />
            <Row label="צולם" value={formatInstant(attachment.created_at)} />
          </Card>
        ))
      )}

      {ticket.status === 'in_progress' ? (
        <Button
          label={busy ? 'רגע…' : 'צילום תיעוד'}
          onPress={() => addPhoto('camera')}
          disabled={busy}
        />
      ) : null}

      {canMoveTo('in_progress') ? (
        <Button
          label={busy ? 'מעדכן…' : 'התחלת טיפול'}
          onPress={() => move('in_progress')}
          disabled={busy}
        />
      ) : null}

      {ticket.status === 'in_progress' ? (
        <>
          {/* Exactly two ways out, each named for itself (round 2c part ד.7):
              the outcome is a button, not a choice inside a form. */}
          <Button
            label="הושלם"
            onPress={() => {
              setClosing('done');
            }}
            disabled={busy}
          />
          <Button
            label="לא הושלם"
            tone="secondary"
            onPress={() => {
              setClosing('incomplete');
            }}
            disabled={busy}
          />
        </>
      ) : null}

      {/*
       * A technician only ever reads their own tickets (tickets/read is
       * own-scope for them), so this ticket is their work. A senior technician
       * is not offered the form: the matrix gives them no overage row.
       */}
      {online ? (
        <>
          <RaiseOverage source={{ kind: 'ticket', id: ticket.id }} isOwnWork />

          <TicketCatalogBlock ticket={ticket} mayPlan reload={state.reload} />
          <SurchargesBlock kind="ticket" sourceId={ticket.id} isOwnWork />
        </>
      ) : (
        <Note>
          בקשת זמן נוסף, בחירת עבודה מהמחירון ותוספת לעבודה דורשות רשת — הן נשלחות ללקוח או למשרד
          מיד. כשתחזור הרשת הן יופיעו כאן.
        </Note>
      )}

      {/* "הושלם": the documentation step. A photograph or a note — at least
          one — before the item may close (owner decision 30/09). */}
      <BottomSheet
        visible={closing === 'done'}
        title="הושלם"
        explanation="תיעוד לפני הסגירה: צילום של העבודה שבוצעה או הערת סיכום — לפחות אחד מהשניים."
        submitLabel="סגירת הפריט"
        cancelLabel="חזרה לפריט"
        busy={busy}
        submitDisabled={!hasAfterPhoto && !hasClosureNote}
        onSubmit={submitDone}
        onClose={() => {
          setClosing(null);
        }}
      >
        <Text style={styles.hint}>
          {documentationCount === 0
            ? 'עדיין לא צורף תיעוד.'
            : documentationCount === 1
              ? 'צילום אחד מצורף לפריט.'
              : `${String(documentationCount)} צילומים מצורפים לפריט.`}
        </Text>
        <View style={styles.sheetActions}>
          <View style={styles.sheetAction}>
            <Button
              label="צילום מהמצלמה"
              tone="secondary"
              onPress={() => addPhoto('camera')}
              disabled={busy}
            />
          </View>
          <View style={styles.sheetAction}>
            <Button
              label="בחירה מהגלריה"
              tone="secondary"
              onPress={() => addPhoto('gallery')}
              disabled={busy}
            />
          </View>
        </View>
        <TextInput
          style={styles.input}
          value={closureNote}
          onChangeText={setClosureNote}
          placeholder="הערת סיכום (במקום צילום או בנוסף לו)"
          placeholderTextColor={palette.placeholder}
          multiline
          maxLength={2000}
        />
        {hasAfterPhoto || hasClosureNote ? null : (
          <Text style={styles.hint}>סגירת הפריט נפתחת ברגע שיש צילום או הערה.</Text>
        )}
      </BottomSheet>

      {/* "לא הושלם": the reason is the record the office decides from. */}
      <BottomSheet
        visible={closing === 'incomplete'}
        title="לא הושלם"
        explanation="הסיבה נרשמת על הפריט והמשרד מחליט מה הלאה. הפריט יסומן ׳לא הושלם׳."
        tone="danger"
        submitLabel="שמירה כלא הושלם"
        cancelLabel="חזרה לפריט"
        busy={busy}
        submitDisabled={incompleteReason.trim().length === 0}
        onSubmit={submitIncomplete}
        onClose={() => {
          setClosing(null);
        }}
      >
        <TextInput
          style={styles.input}
          value={incompleteReason}
          onChangeText={setIncompleteReason}
          placeholder="מדוע לא ניתן היה להשלים?"
          placeholderTextColor={palette.placeholder}
          multiline
          maxLength={2000}
        />
      </BottomSheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  title: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
  notice: { fontSize: T.help, textAlign: 'right', color: palette.successText },
  tags: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  sheetActions: { flexDirection: 'row-reverse', gap: 8 },
  sheetAction: { flex: 1 },
  input: {
    borderWidth: 1,
    borderColor: palette.sand,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: T.body,
    textAlign: 'right',
    minHeight: 90,
    textAlignVertical: 'top',
    backgroundColor: palette.white,
  },
});
