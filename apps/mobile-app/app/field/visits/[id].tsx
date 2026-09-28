import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';

import { getVisit } from '@argaman/api-client';
import { evaluateVisitTransition } from '@argaman/business-rules';
import type { IsoDate } from '@argaman/shared-types';
import {
  Badge,
  Button,
  Card,
  ErrorPanel,
  Loading,
  Row,
  SectionTitle,
  displayMessage,
  errorReference,
  formatInstantTime,
  formatIsoDateLong,
  formatLocalTime,
  formatMinutes,
  newClientChangeId,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { RaiseOverage } from '@/components/raise-overage';
import { SurchargesBlock } from '@/components/catalog-work';
import { SyncBanner } from '@/components/sync-banner';
import { VisitChecklists } from '@/components/visit-checklists';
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
 */
export default function VisitScreen() {
  const { api, actor } = useSession();
  const { engine, syncNow, refresh } = useOffline();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const visitId = params.id;

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionReference, setActionReference] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => getVisit(api, visitId), [api, visitId]);
  const state = useAsync(load, [api, visitId]);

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

  const visit = state.data;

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
          setActionError('העדכון לא התקבל. פרטים במסך הסנכרון.');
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
    Alert.alert('סיום הביקור', 'לסמן את הביקור כהושלם?', [
      { text: 'חזרה', style: 'cancel' },
      { text: 'סיום', onPress: () => move('completed') },
    ]);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <SyncBanner />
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
        <Text style={styles.hint}>
          ניתן לסיים את הביקור לאחר שכל הקריאות יסומנו כהושלמו או כלא הושלמו.
        </Text>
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
      <RaiseOverage source={{ kind: 'visit', id: visit.id }} isOwnWork />
      <SurchargesBlock kind="visit" sourceId={visit.id} isOwnWork />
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
