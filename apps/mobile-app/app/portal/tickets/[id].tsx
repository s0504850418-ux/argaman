import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { useLocalSearchParams } from 'expo-router';
import { Image, ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  cancelTicket,
  getTicket,
  getTicketAttachmentUrl,
  listTicketAttachments,
} from '@argaman/api-client';
import { canCustomerCancelTicket } from '@argaman/business-rules';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  ErrorPanel,
  Loading,
  Note,
  Row,
  SectionTitle,
  displayMessage,
  errorReference,
  formatInstant,
  formatIsoDateLong,
  formatLocalTime,
  newClientChangeId,
  useAsync,
  useSession,
} from '@argaman/mobile-core';

import { SurchargesBlock, TicketCatalogBlock } from '@/components/catalog-work';
import {
  ATTACHMENT_TAG_LABELS,
  TICKET_PRIORITY_LABELS,
  TICKET_STATUS_LABELS,
  labelFor,
} from '@argaman/shared-types';
import type { IsoDate } from '@argaman/shared-types';

import { nativeFonts, palette, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;
/**
 * One ticket, and the only action a customer has on it.
 *
 * The cancellation window is evaluated here with the same shared rule the
 * server enforces, so the button disappears once it has closed rather than
 * being offered and then refused. The server remains the authority — a device
 * clock is not something a business rule may depend on — so a refusal is still
 * displayed if one comes back.
 *
 * The photos are the technician's own record of the work. A ticket cannot be
 * closed without one, so the customer paying for it should be able to see it.
 * Each link is signed per request and expires in minutes: there is no durable
 * URL anywhere in this system, because a link that outlived the permission
 * behind it would be a permission nobody could revoke.
 */

/** Enough to show the work without issuing a signed link per thumbnail forever. */
const MAX_PHOTOS = 8;

export default function TicketDetailScreen() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const ticketId = params.id;

  const [cancelError, setCancelError] = useState<string | null>(null);
  const [cancelReference, setCancelReference] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The app's own window (round 2b item 5), never the system's Alert.
  const [confirmingCancel, setConfirmingCancel] = useState(false);

  const load = useCallback(async () => {
    const ticket = await getTicket(api, ticketId);

    // A ticket with no readable photos is not a broken ticket, so a failure
    // here leaves the rest of the screen intact.
    const attachments = await listTicketAttachments(api, ticketId).catch(() => []);
    const photos = await Promise.all(
      attachments
        .filter((attachment) => attachment.upload_status === 'uploaded')
        .slice(0, MAX_PHOTOS)
        .map(async (attachment) => {
          const link = await getTicketAttachmentUrl(api, ticketId, attachment.id).catch(() => null);
          return link === null ? null : { id: attachment.id, tag: attachment.tag, url: link.url };
        }),
    );

    return { ticket, photos: photos.filter((photo) => photo !== null) };
  }, [api, ticketId]);

  const state = useAsync(load, [api, ticketId]);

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

  const { ticket, photos } = state.data;

  const cancellationWindow = canCustomerCancelTicket({
    visitDate: ticket.visit_scheduled_date as IsoDate | null,
    now: new Date(),
  });
  const isTerminal =
    ticket.status === 'done' || ticket.status === 'cancelled' || ticket.status === 'incomplete';
  const canCancel = !isTerminal && cancellationWindow.ok;

  const doCancel = () => {
    if (busy) return;
    setBusy(true);
    setCancelError(null);
    setCancelReference(null);

    cancelTicket(api, ticket.id, { client_change_id: newClientChangeId() })
      .then(() => {
        state.reload();
      })
      .catch((thrown: unknown) => {
        setCancelError(displayMessage(thrown));
        setCancelReference(errorReference(thrown));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const confirmCancel = () => {
    setConfirmingCancel(true);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.title}>{ticket.title}</Text>
      <Badge label={labelFor(TICKET_STATUS_LABELS, ticket.status)} />

      <Card>
        <Row label="דחיפות" value={labelFor(TICKET_PRIORITY_LABELS, ticket.priority)} />
        <Row label="נפתחה" value={formatInstant(ticket.created_at)} />
        {ticket.incomplete_reason === null ? null : (
          <Row label="סיבה" value={ticket.incomplete_reason} />
        )}
      </Card>

      {ticket.description === null || ticket.description === '' ? null : (
        <>
          <SectionTitle>פירוט</SectionTitle>
          <Card>
            <Text style={styles.body}>{ticket.description}</Text>
          </Card>
        </>
      )}

      {photos.length === 0 ? null : (
        <>
          <SectionTitle>תמונות מהעבודה</SectionTitle>
          <View style={styles.photos}>
            {photos.map((photo) => (
              <View key={photo.id} style={styles.photo}>
                <Image
                  source={{ uri: photo.url }}
                  style={styles.image}
                  resizeMode="cover"
                  accessibilityLabel={labelFor(ATTACHMENT_TAG_LABELS, photo.tag)}
                />
                <Text style={styles.photoTag}>{labelFor(ATTACHMENT_TAG_LABELS, photo.tag)}</Text>
              </View>
            ))}
          </View>
        </>
      )}

      <SectionTitle>הביקור המשויך</SectionTitle>
      {ticket.visit_scheduled_date === null ? (
        <Note>הקריאה עדיין לא שויכה לביקור. המשרד ישבץ אותה לביקור הקרוב.</Note>
      ) : (
        <Card>
          <Row label="מועד" value={formatIsoDateLong(ticket.visit_scheduled_date)} />
          {ticket.visit_scheduled_start_time === null ? null : (
            <Row label="שעה" value={formatLocalTime(ticket.visit_scheduled_start_time)} />
          )}
        </Card>
      )}

      {cancelError === null ? null : (
        <ErrorPanel message={cancelError} reference={cancelReference} />
      )}

      {canCancel ? (
        <Button
          label={busy ? 'מבטל…' : 'ביטול הקריאה'}
          tone="danger"
          onPress={confirmCancel}
          disabled={busy}
        />
      ) : isTerminal || cancellationWindow.ok ? null : (
        // The window has closed. Saying so, with the reason, is more useful
        // than a button that refuses.
        <Note>{cancellationWindow.message}</Note>
      )}

      {/* The tier (an estimate) and the actual time; a surcharge waits for the account owner (§40). */}
      <TicketCatalogBlock ticket={ticket} mayPlan={false} reload={state.reload} />
      <SurchargesBlock kind="ticket" sourceId={ticket.id} isOwnWork={false} />

      <Button label="חזרה לרשימה" tone="secondary" onPress={() => router.push('/portal/tickets')} />

      <ConfirmDialog
        visible={confirmingCancel}
        title="ביטול הקריאה"
        message="לבטל את הקריאה?"
        confirmLabel="ביטול הקריאה"
        tone="danger"
        busy={busy}
        onConfirm={() => {
          setConfirmingCancel(false);
          doCancel();
        }}
        onCancel={() => {
          setConfirmingCancel(false);
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  title: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
  photos: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 10 },
  photo: { gap: 4 },
  image: { width: 104, height: 104, borderRadius: 8, backgroundColor: palette.sky },
  photoTag: { fontSize: T.caption, textAlign: 'center', opacity: 0.6 },
});
