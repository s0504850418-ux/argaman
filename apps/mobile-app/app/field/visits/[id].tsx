import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { getVisit } from '@argaman/api-client';
import { evaluateVisitTransition } from '@argaman/business-rules';
import { recordKey, visitFromDays, withQueuedVisit } from '@argaman/offline-core';
import type { IsoDate } from '@argaman/shared-types';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  ErrorPanel,
  Loading,
  Note,
  Row,
  SavedFlash,
  SectionTitle,
  displayMessage,
  errorReference,
  formatInstantTime,
  formatIsoDateLong,
  formatLocalTime,
  formatMinutes,
  formatInstant,
  newClientChangeId,
  useSavedFlash,
  useSession,
} from '@argaman/mobile-core';
import { RaiseOverage } from '@/components/raise-overage';
import { SurchargesBlock } from '@/components/catalog-work';
import { SyncBanner } from '@/components/sync-banner';
import { VisitChecklists } from '@/components/visit-checklists';
import { useFieldRead } from '@/lib/field-read';
import { openNavigation } from '@/lib/maps';
import { useOffline } from '@/lib/offline';

import {
  TICKET_PRIORITY_LABELS,
  TICKET_STATUS_LABELS,
  VISIT_STATUS_LABELS,
  labelFor,
} from '@argaman/shared-types';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One visit: where it is, what has to happen there, and the two buttons that
 * move it.
 *
 * Whether each button is offered is decided by the same transition evaluator
 * the server runs, given this technician's own role and assignment. A button
 * that would be refused is not shown — and when the server refuses anyway,
 * because it holds the authoritative clock and record, the refusal is
 * displayed rather than swallowed.
 *
 * With no signal it opens from the phone (owner instruction, round 2a item 0,
 * 2026-09-29; OFFLINE_SYNC_SPEC.md §1): the copy kept by the last read or the
 * sync's prefetch, or the one inside the cached day, with what the phone did
 * and has not sent yet laid over it — a visit started here reads "in
 * progress", its tickets closed here read "done", and the next button is
 * offered at once. Every move is queued and sent when the signal returns.
 * What cannot work without a signal — an overage or a surcharge, which ask
 * the customer now (§1, out of offline scope) — says so instead of failing.
 */
export default function VisitScreen() {
  const { api, actor } = useSession();
  const { engine, syncNow, refresh, changes, online } = useOffline();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const visitId = params.id;

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionReference, setActionReference] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  // "נשמר ✓" (round 2b item 3א): only after a round-trip that reached the server.
  const saved = useSavedFlash();

  const state = useFieldRead(
    recordKey.visit(visitId),
    () => getVisit(api, visitId),
    (store) => visitFromDays(store, visitId),
  );

  if (state.loading) return <Loading />;

  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={state.error ?? 'הביקור לא נמצא.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const visit = withQueuedVisit(state.data.data, changes);
  const fromPhone = state.data.source !== 'server';

  /** Queued like every other change, so one path covers both connectivities. */
  const move = (status: 'in_progress' | 'completed') => {
    if (busy || engine === null) return;
    setBusy(true);
    setActionError(null);
    setActionReference(null);

    void (async () => {
      try {
        await engine.queueChange({
          entity: 'visit',
          entityId: visit.id,
          operation: { kind: 'visit_status', status },
          localBaseVersion: visit.version,
          clientChangeId: newClientChangeId(),
        });

        const report = await syncNow();
        if (report !== null && report.conflicted + report.rejected > 0) {
          setActionError('העדכון לא התקבל. פרטים ב׳עבודה שממתינה לשליחה׳.');
        } else if (report !== null && report.applied + report.alreadyApplied > 0) {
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

  const transitionActor =
    actor?.actor_type === 'employee'
      ? {
          kind: 'employee' as const,
          role: actor.role,
          // Reaching this screen at all required an assignment, or a role with
          // full visit scope; either way the server has already agreed.
          isAssignedToRecord: true,
        }
      : null;

  const canMoveTo = (status: 'in_progress' | 'completed'): boolean => {
    if (transitionActor === null) return false;
    return evaluateVisitTransition({
      from: visit.status,
      to: status,
      actor: transitionActor,
      scheduledDate: visit.scheduled_date as IsoDate,
      allTicketsTerminal: visit.all_tickets_terminal,
      now: new Date(),
    }).ok;
  };

  const confirmComplete = () => {
    setConfirming(true);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <SyncBanner />
      {fromPhone ? (
        <Note>
          {state.data.fetchedAt === null
            ? 'מוצג מהזיכרון של הטלפון.'
            : `מוצג מהזיכרון של הטלפון (נשמר ${formatInstant(state.data.fetchedAt)}).`}
        </Note>
      ) : null}
      <Text style={styles.siteName}>{visit.site_name}</Text>
      <Text style={styles.address}>{visit.site_address}</Text>
      <Badge label={labelFor(VISIT_STATUS_LABELS, visit.status)} />
      {/* Waze first, then the phone's chooser (owner instruction, round 2a item 6, 2026-09-29). */}
      <Button
        label="ניווט"
        tone="secondary"
        onPress={() => {
          void openNavigation(visit.site_address);
        }}
      />

      <Card>
        <Row label="תאריך" value={formatIsoDateLong(visit.scheduled_date)} />
        <Row label="שעה" value={formatLocalTime(visit.scheduled_start_time)} />
        <Row label="משך מתוכנן" value={formatMinutes(visit.planned_duration_minutes)} />
        {visit.actual_start_at === null ? null : (
          <Row label="התחיל בפועל" value={formatInstantTime(visit.actual_start_at)} />
        )}
        {visit.actual_end_at === null ? null : (
          <Row label="הסתיים בפועל" value={formatInstantTime(visit.actual_end_at)} />
        )}
      </Card>

      {actionError === null ? null : (
        <ErrorPanel message={actionError} reference={actionReference} />
      )}
      <SavedFlash visible={saved.visible} />

      {canMoveTo('in_progress') ? (
        <Button
          label={busy ? 'מעדכן…' : 'התחלת הביקור'}
          onPress={() => move('in_progress')}
          disabled={busy}
        />
      ) : null}

      {canMoveTo('completed') ? (
        <Button label={busy ? 'מעדכן…' : 'סיום הביקור'} onPress={confirmComplete} disabled={busy} />
      ) : visit.status === 'in_progress' && !visit.all_tickets_terminal ? (
        <>
          {/* The button stays visible and disabled (round 2b item 10), with the
              one sentence that says what unlocks it. The checklist never blocks. */}
          <Button label="סיום הביקור" onPress={confirmComplete} disabled />
          <Text style={styles.hint}>
            ניתן לסיים את הביקור לאחר שכל הקריאות יסומנו כהושלמו או כלא הושלמו.
          </Text>
        </>
      ) : null}

      <SectionTitle>קריאות בביקור</SectionTitle>
      {visit.tickets.length === 0 ? (
        <Text style={styles.hint}>אין קריאות משויכות לביקור זה.</Text>
      ) : (
        visit.tickets.map((ticket) => (
          <Card key={ticket.id} onPress={() => router.push(`/field/tickets/${ticket.id}`)}>
            <Text style={styles.ticketTitle}>{ticket.title}</Text>
            <Row label="דחיפות" value={labelFor(TICKET_PRIORITY_LABELS, ticket.priority)} />
            <Badge label={labelFor(TICKET_STATUS_LABELS, ticket.status)} />
          </Card>
        ))
      )}

      <VisitChecklists visitId={visit.id} />

      <Button
        label="מה נכלל — מחירון אחזקה"
        tone="secondary"
        onPress={() => router.push('/field/catalog')}
      />

      {/* A technician reads only visits they are assigned to, so this one is theirs. */}
      {online ? (
        <>
          <RaiseOverage source={{ kind: 'visit', id: visit.id }} isOwnWork />
          <SurchargesBlock kind="visit" sourceId={visit.id} isOwnWork />
        </>
      ) : (
        <Note>
          בקשת זמן נוסף ותוספת לעבודה דורשות רשת — הלקוח מתבקש לאשר מיד. כשתחזור הרשת הן יופיעו כאן.
        </Note>
      )}

      <ConfirmDialog
        visible={confirming}
        title="סיום הביקור"
        message="לסמן את הביקור כהושלם?"
        confirmLabel="סיום"
        onConfirm={() => {
          setConfirming(false);
          move('completed');
        }}
        onCancel={() => {
          setConfirming(false);
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  siteName: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  address: { fontSize: T.help, textAlign: 'right', opacity: 0.6 },
  ticketTitle: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
});
