import { useCallback } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { getTechnicianDay, listTicketAttachments } from '@argaman/api-client';
import { businessDate } from '@argaman/business-rules';
import {
  Card,
  Empty,
  ErrorPanel,
  Loading,
  Row,
  SectionTitle,
  formatInstant,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { ATTACHMENT_TAG_LABELS, UPLOAD_STATUS_LABELS, labelFor } from '@argaman/shared-types';

/**
 * What has not finished travelling yet.
 *
 * OFFLINE_SYNC_SPEC.md section 8 requires a dedicated screen listing pending
 * and failed items, because a technician who closed a job needs to be able to
 * check that it actually left the device rather than assume it.
 *
 * Today it lists the photo queue, which is the half that exists: an attachment
 * whose record reached the server while its bytes have not. The outbound
 * change queue is the other half and arrives with the offline layer; until
 * then every status change is written straight through, so a change that
 * succeeded is a change that is on the server, and one that failed was
 * reported at the moment it failed.
 */
export default function SyncStatusScreen() {
  const { api, actor } = useSession();
  const employeeId = actor?.id ?? null;
  const today = businessDate(new Date());

  const load = useCallback(async () => {
    if (employeeId === null) return [];

    const day = await getTechnicianDay(api, employeeId, today);
    const ticketIds = day.visits.flatMap((visit) =>
      visit.tickets.map((ticket) => ({ id: ticket.id, title: ticket.title })),
    );

    // Bounded by the day, which is a handful of tickets. An unbounded sweep of
    // every ticket the technician has ever touched is exactly the request that
    // fails on the connection this screen exists to diagnose.
    const perTicket = await Promise.all(
      ticketIds.map(async (ticket) => {
        const attachments = await listTicketAttachments(api, ticket.id);
        return attachments
          .filter((attachment) => attachment.upload_status !== 'uploaded')
          .map((attachment) => ({ ...attachment, ticketTitle: ticket.title }));
      }),
    );

    return perTicket.flat();
  }, [api, employeeId, today]);

  const state = useAsync(load, [api, employeeId, today]);

  if (state.loading) return <Loading label="בודק מצב סנכרון…" />;

  if (state.error !== null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      </View>
    );
  }

  const pending = state.data ?? [];

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <SectionTitle>תמונות שממתינות להעלאה</SectionTitle>
      {pending.length === 0 ? (
        <Empty label="הכול מסונכרן. אין פריטים ממתינים." />
      ) : (
        pending.map((item) => (
          <Card key={item.id}>
            <Text style={styles.title}>{item.ticketTitle}</Text>
            <Row label="סוג" value={labelFor(ATTACHMENT_TAG_LABELS, item.tag)} />
            <Row label="מצב" value={labelFor(UPLOAD_STATUS_LABELS, item.upload_status)} />
            <Row label="נוצר" value={formatInstant(item.created_at)} />
          </Card>
        ))
      )}
      <Text style={styles.note}>הרשימה מציגה את הקריאות של היום.</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb' },
  padded: { flex: 1, padding: 16 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  note: { fontSize: 12, textAlign: 'right', opacity: 0.6, marginTop: 8 },
});
