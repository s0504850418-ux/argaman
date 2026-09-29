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
  Chip,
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
import { capturePhoto, preparePhoto } from '@/lib/photos';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The screen a technician actually works from.
 *
 * Three things happen here and nowhere else in the app: starting the work,
 * photographing it, and closing the ticket. The photo is not decoration —
 * STATE_MACHINES.md section 1 requires it before `in_progress` may become
 * `done`, so the close button stays disabled until an "after" attachment
 * exists.
 *
 * "Exists" means the record, not the finished upload. A technician standing in
 * a basement has photographed the work; making them wait for a bar of signal
 * before they can close the job would be enforcing the rule against the wrong
 * person. The upload state is shown instead, so nobody has to wonder.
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
  const [incompleteReason, setIncompleteReason] = useState('');
  // The outcome sheet (round 2b item 10): one window choosing how the
  // treatment ended — done, or not completed with its mandatory reason.
  const [finishing, setFinishing] = useState(false);
  const [outcome, setOutcome] = useState<'done' | 'incomplete'>('done');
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

  // The record is what the rule needs; a failed upload does not count, because
  // those bytes are not coming.
  /*
   * A queued photo counts.
   *
   * The rule is that the work was photographed, not that the bytes have
   * arrived. A technician in a basement has photographed it, and the record
   * the queue will create is what the state machine asks for.
   */
  const hasAfterPhoto =
    attachments.some(
      (attachment) => attachment.tag === 'after' && attachment.upload_status !== 'failed',
    ) ||
    afterPhotoOnServer ||
    photosOnPhone.some((photo) => photo.tag === 'after');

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
  const move = (to: 'in_progress' | 'done' | 'incomplete', reason?: string) => {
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
            note: null,
          },
          // The version this screen was rendered from. If the office moved the
          // ticket meanwhile, this conflicts rather than overwriting them.
          localBaseVersion: ticket.version,
          clientChangeId: newClientChangeId(),
        });

        const report = await syncNow();
        setIncompleteReason('');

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

  const takePhoto = () => {
    if (busy || engine === null) return;
    setBusy(true);
    setActionError(null);
    setNotice(null);

    void (async () => {
      try {
        const captured = await capturePhoto();
        if (captured.kind === 'denied') {
          setActionError('אין הרשאה למצלמה. אפשרו גישה בהגדרות המכשיר.');
          return;
        }
        if (captured.kind === 'cancelled') return;

        const prepared = await preparePhoto(captured.uri);

        // Queued rather than uploaded here. Section 6 keeps images off the path
        // a status change takes, so a slow photo never holds up closing a job —
        // and the record it produces is what satisfies the mandatory photo rule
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

  /** The sheet's one submit: the chosen outcome through the same queue as ever. */
  const submitOutcome = () => {
    if (outcome === 'done') {
      setFinishing(false);
      move('done');
      return;
    }
    const reason = incompleteReason.trim();
    if (reason.length === 0) return;
    setFinishing(false);
    move('incomplete', reason);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <SyncBanner />
      {fromPhone ? <Note>מוצג מהזיכרון של הטלפון.</Note> : null}
      <Text style={styles.title}>{ticket.title}</Text>
      <Badge label={labelFor(TICKET_STATUS_LABELS, ticket.status)} />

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
        <Button label={busy ? 'רגע…' : 'צילום תיעוד'} onPress={takePhoto} disabled={busy} />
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
          {/* One primary by state (round 2b item 10): the outcome — done, or
              not completed with a reason — is chosen in the sheet, so the
              incomplete path stays reachable while the photo rule still
              guards "done" alone. */}
          <Button
            label={busy ? 'מעדכן…' : 'סיום הטיפול'}
            onPress={() => {
              setOutcome('done');
              setFinishing(true);
            }}
            disabled={busy}
          />
          {hasAfterPhoto ? null : (
            <Text style={styles.hint}>לא ניתן לסגור קריאה ללא צילום תיעוד.</Text>
          )}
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

      <BottomSheet
        visible={finishing}
        title="סיום הטיפול"
        explanation="בחרו את התוצאה: הושלמה, או שהטיפול לא הושלם — עם סיבה שנרשמת בקריאה."
        tone={outcome === 'incomplete' ? 'danger' : 'primary'}
        submitLabel={outcome === 'incomplete' ? 'שמירה כלא הושלמה' : 'סימון כהושלמה'}
        cancelLabel="חזרה לקריאה"
        submitDisabled={
          outcome === 'incomplete' ? incompleteReason.trim().length === 0 : !hasAfterPhoto
        }
        onSubmit={submitOutcome}
        onClose={() => setFinishing(false)}
      >
        <View style={styles.outcomes}>
          <Chip label="הושלמה" active={outcome === 'done'} onPress={() => setOutcome('done')} />
          <Chip
            label="הטיפול לא הושלם"
            active={outcome === 'incomplete'}
            onPress={() => setOutcome('incomplete')}
          />
        </View>
        {outcome === 'incomplete' ? (
          <TextInput
            style={styles.input}
            value={incompleteReason}
            onChangeText={setIncompleteReason}
            placeholder="מדוע לא ניתן היה להשלים?"
            multiline
            maxLength={2000}
          />
        ) : hasAfterPhoto ? null : (
          <Text style={styles.hint}>לא ניתן לסגור קריאה ללא צילום תיעוד.</Text>
        )}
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
  outcomes: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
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
