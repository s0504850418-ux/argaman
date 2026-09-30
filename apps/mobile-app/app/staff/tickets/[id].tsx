import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  cancelTicket,
  getSite,
  getTicket,
  getVisit,
  listTicketAttachments,
  updateTicketStatus,
} from '@argaman/api-client';
import type {
  SiteSummary,
  TicketAttachmentSummary,
  TicketSummary,
  VisitDetail,
} from '@argaman/api-client';
import {
  ActionRow,
  Badge,
  BottomSheet,
  Button,
  Card,
  ClosedSelect,
  ErrorPanel,
  FactsCard,
  Field,
  Note,
  Row,
  SectionTitle,
  displayMessage,
  formatInstant,
  formatIsoDateLong,
  formatLocalTime,
  formatMinutes,
  isOffline,
  newClientChangeId,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  ATTACHMENT_TAG_LABELS,
  TICKET_PRIORITY_LABELS,
  TICKET_STATUSES,
  TICKET_STATUS_LABELS,
  UPLOAD_STATUS_LABELS,
  fileTypeLabel,
  labelFor,
} from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';

import { RaiseOverage } from '@/components/raise-overage';
import { SurchargesBlock, TicketCatalogBlock, hoursToMinutes } from '@/components/catalog-work';
import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { telephoneHref } from '@/lib/crm-helpers';
import { openNavigation } from '@/lib/maps';
import { capturePhoto, preparePhoto, uploadPhoto } from '@/lib/photos';
import { optional, siteLabel, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One ticket, in the entity-screen template (round 2b items 10א and 10ב):
 * what it is, one card of facts, one primary act for its state, and every
 * other action a row under "עוד פעולות" opening one sheet.
 *
 * The state machine is not repeated here. Every status is offered in the
 * status sheet and the server decides which move is legal, because
 * STATE_MACHINES.md section 1 is enforced in one place and a copy in the
 * interface would be a second opinion.
 *
 * Assigning technicians happens on the visit screen (item 10ב): the visit is
 * one facts row here, and opening it is how the office reaches the
 * assignment. The visit's own card, address and times live there too.
 */
interface TicketPage {
  ticket: TicketSummary;
  attachments: TicketAttachmentSummary[];
  visit: VisitDetail | null;
  site: SiteSummary | null;
}

export default function StaffTicketScreen() {
  return (
    <OwnerOnly>
      <TicketDetail />
    </OwnerOnly>
  );
}

function TicketDetail() {
  const { api } = useSession();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();

  const load = useCallback(async (): Promise<TicketPage> => {
    const ticket = await getTicket(api, id);
    const [attachments, visit, site] = await Promise.all([
      listTicketAttachments(api, id).catch(() => [] as TicketAttachmentSummary[]),
      ticket.visit_id === null
        ? Promise.resolve(null)
        : getVisit(api, ticket.visit_id).catch(() => null),
      getSite(api, ticket.site_id).catch(() => null),
    ]);
    return { ticket, attachments, visit, site };
  }, [api, id]);
  const state = useAsync(load, [api, id]);

  return (
    <Loaded state={state} notFound="הקריאה לא נמצאה.">
      {(page) => <TicketBody page={page} reload={state.reload} onCancelled={() => router.back()} />}
    </Loaded>
  );
}

/** "זמן משוער לפי המחירון": the tier's quota hours as minutes, or the honest "לא נקבע". */
function tierEstimateLabel(ticket: TicketSummary): string {
  const estimate = hoursToMinutes(ticket.maintenance_tier?.quota_hours);
  return estimate === null ? 'לא נקבע' : formatMinutes(estimate);
}

/** The attachments as one facts line — never an empty section (item 10ב). */
function attachmentsLabel(attachments: readonly TicketAttachmentSummary[]): string {
  if (attachments.length === 0) return 'אין קבצים מצורפים';
  if (attachments.length === 1) return 'קובץ אחד מצורף';
  return `${String(attachments.length)} קבצים מצורפים`;
}

type Sheet = 'status' | 'decision' | 'cancel' | null;

function TicketBody({
  page,
  reload,
  onCancelled,
}: {
  page: TicketPage;
  reload: () => void;
  onCancelled: () => void;
}) {
  const { api, supabase } = useSession();
  const router = useRouter();
  const { ticket, attachments, visit, site } = page;

  const status = useAction();
  const cancel = useAction();

  const [sheet, setSheet] = useState<Sheet>(null);
  const [nextStatus, setNextStatus] = useState<TicketStatus>(ticket.status);
  const [incompleteReason, setIncompleteReason] = useState('');
  const [note, setNote] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  // The "החלטה" sheet on a not-completed ticket: back to the next visit, or cancel.
  const [decision, setDecision] = useState<'next_visit' | 'cancel'>('next_visit');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [photoNotice, setPhotoNotice] = useState<string | null>(null);

  // Who holds the visit (round 2b item 10, staff-only `assignments` on
  // GET /visits/:id): the facts row's name and the contact row.
  const assigned = visit?.assignments ?? [];
  const first = assigned[0];
  const firstHref = first === undefined ? null : telephoneHref(first.phone);
  const contactable = ticket.status === 'assigned_to_visit' || ticket.status === 'in_progress';

  const openSheet = (which: Exclude<Sheet, null>) => {
    status.clear();
    cancel.clear();
    setSheet(which);
  };

  /**
   * "+ צילום" — the same camera-shrink-upload path the technician's queue
   * uses, run directly (createTicketAttachment → signed URL → confirm), with
   * `tag: 'general'` so an office photo never stands in for the technician's
   * mandatory completion photo. Online-only: the owner's screens have no
   * offline queue, so a failure says the network is what it needs.
   */
  const takePhoto = () => {
    if (photoBusy) return;
    setPhotoError(null);
    setPhotoNotice(null);
    setPhotoBusy(true);
    void (async () => {
      try {
        const captured = await capturePhoto();
        if (captured.kind === 'denied') {
          setPhotoError('אין הרשאה למצלמה. אפשרו גישה בהגדרות המכשיר.');
          return;
        }
        if (captured.kind === 'cancelled') return;
        const prepared = await preparePhoto(captured.uri);
        const result = await uploadPhoto({
          api,
          supabase,
          ticketId: ticket.id,
          photo: prepared,
          tag: 'general',
          clientChangeId: newClientChangeId(),
        });
        if (result.uploaded) setPhotoNotice('התמונה הועלתה.');
        else setPhotoError(result.uploadError ?? 'ההעלאה לא הסתיימה. נסו שוב.');
        reload();
      } catch (thrown: unknown) {
        setPhotoError(
          isOffline(thrown)
            ? 'צילום מהמסך הזה נשלח מיד ולכן דורש רשת. בדקו את החיבור ונסו שוב.'
            : displayMessage(thrown),
        );
      } finally {
        setPhotoBusy(false);
      }
    })();
  };

  const submitStatus = () => {
    status.run(async () => {
      await updateTicketStatus(api, ticket.id, {
        status: nextStatus,
        incomplete_reason: optional(incompleteReason),
        note: optional(note),
        // The version the screen was rendered from: a ticket that moved while
        // it was open is refused rather than overwritten.
        expected_version: ticket.version,
      });
      setSheet(null);
      reload();
    }, 'המצב נשמר.');
  };

  const submitCancel = () => {
    cancel.run(async () => {
      await cancelTicket(api, ticket.id, { reason: optional(cancelReason) });
      setSheet(null);
      onCancelled();
    }, 'הקריאה בוטלה.');
  };

  const submitDecision = () => {
    if (decision === 'cancel') {
      submitCancel();
      return;
    }
    status.run(async () => {
      await updateTicketStatus(api, ticket.id, {
        status: 'open',
        expected_version: ticket.version,
      });
      setSheet(null);
      reload();
    }, 'הקריאה חזרה להמתין לביקור הבא.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {/* 1. What it is: the fault, its state always in words, one context line. */}
      <Text style={styles.heading}>{ticket.title}</Text>
      <Badge label={labelFor(TICKET_STATUS_LABELS, ticket.status)} />
      <Text style={styles.hint}>
        {site === null ? '' : `${siteLabel(site)} · `}נפתחה {formatInstant(ticket.created_at)}
      </Text>

      {/* 2. One card of facts. The visit is one row of it (item 10ב) and opens
          the visit screen — assignment and the visit's own details live there. */}
      <FactsCard>
        {visit === null ? (
          <Row label="הביקור" value="לא שויכה לביקור" />
        ) : (
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push(`/staff/visits/${visit.id}`)}
          >
            <Row
              label="הביקור"
              value={`${formatIsoDateLong(visit.scheduled_date)} · ${formatLocalTime(visit.scheduled_start_time)}${
                first === undefined ? '' : ` · ${first.full_name}`
              } ›`}
            />
          </Pressable>
        )}
        <Row label="דחיפות" value={labelFor(TICKET_PRIORITY_LABELS, ticket.priority)} />
        <Row label="זמן משוער לפי המחירון" value={tierEstimateLabel(ticket)} />
        {attachments.length === 0 ? null : (
          <Row label="תיעוד" value={attachmentsLabel(attachments)} />
        )}
        {ticket.incomplete_reason === null ? null : (
          <Row label="סיבת אי-השלמה" value={ticket.incomplete_reason} />
        )}
      </FactsCard>
      {ticket.description === null ? null : <Text style={styles.body}>{ticket.description}</Text>}

      {/* 3. Visible state: the files that exist, the catalog card, and the
          surcharges with any pending approval as a highlighted line. No files
          is one small line beside "+ צילום" (item 10ב), never an empty area. */}
      {attachments.map((attachment) => (
        <Card key={attachment.id}>
          <Row label="סוג" value={labelFor(ATTACHMENT_TAG_LABELS, attachment.tag)} />
          <Row label="קובץ" value={fileTypeLabel(attachment.file_type)} />
          <Row label="מצב העלאה" value={labelFor(UPLOAD_STATUS_LABELS, attachment.upload_status)} />
          <Row label="נוצר" value={formatInstant(attachment.created_at)} />
        </Card>
      ))}
      <View style={styles.photoRow}>
        <Button
          label={photoBusy ? 'רגע…' : '+ צילום'}
          tone="secondary"
          size="sm"
          onPress={takePhoto}
          disabled={photoBusy}
        />
        {attachments.length === 0 ? <Text style={styles.hint}>אין קבצים מצורפים.</Text> : null}
      </View>
      {photoNotice === null ? null : <Text style={styles.done}>{photoNotice}</Text>}
      {photoError === null ? null : <ErrorPanel message={photoError} />}

      <TicketCatalogBlock ticket={ticket} mayPlan reload={reload} entry="row" />
      <SurchargesBlock kind="ticket" sourceId={ticket.id} isOwnWork entry="row" />

      {/* 4. One primary act, by state — and on some states none. */}
      {status.done === null ? null : <Text style={styles.done}>{status.done}</Text>}
      {ticket.status === 'open' ? (
        <>
          <Button
            label="שיוך לביקור"
            onPress={() => router.push(`/staff/visits?site_id=${ticket.site_id}`)}
          />
          <Note>השיוך נעשה בלוח הביקורים: פותחים את הביקור המתאים ומשבצים בו.</Note>
        </>
      ) : null}
      {/* Assigned or under way: no primary — the technician works. The
          contact row (round 2b item 10, `assignments` on GET /visits/:id)
          beside the navigation; no number = a sentence, never a dead button. */}
      {contactable && (first !== undefined || site !== null) ? (
        <View style={styles.callRow}>
          {first === undefined ? null : (
            <View style={styles.callItem}>
              {firstHref === null ? (
                <Note>ל{first.full_name} אין טלפון במערכת.</Note>
              ) : (
                <Button
                  label={`התקשר ל${first.full_name}`}
                  onPress={() => {
                    void Linking.openURL(firstHref);
                  }}
                />
              )}
            </View>
          )}
          {site === null ? null : (
            <View style={styles.callItem}>
              <Button
                label="ניווט"
                tone="secondary"
                onPress={() => {
                  void openNavigation(site.address);
                }}
              />
            </View>
          )}
        </View>
      ) : null}
      {ticket.status === 'incomplete' ? (
        <Button label="החלטה" onPress={() => openSheet('decision')} />
      ) : null}

      {/* 5. Everything else: rows, each opening one sheet. Danger last. */}
      <SectionTitle>עוד פעולות</SectionTitle>
      <ActionRow
        title="עדכון מצב הקריאה"
        explanation="כל מצב מוצע; אם המעבר אינו אפשרי, תופיע הודעה שמסבירה למה."
        onPress={() => openSheet('status')}
      />
      <RaiseOverage source={{ kind: 'ticket', id: ticket.id }} isOwnWork entry="row" />
      <ActionRow
        title="ביטול הקריאה"
        explanation="סיבה חובה · נרשם ביומן"
        danger
        onPress={() => openSheet('cancel')}
      />

      <Button label="חזרה לרשימה" tone="secondary" onPress={() => router.push('/staff/tickets')} />

      <BottomSheet
        visible={sheet === 'status'}
        title="עדכון מצב הקריאה"
        explanation="בחרו את המצב החדש. אם המעבר אינו אפשרי, תופיע הודעה שמסבירה למה."
        submitLabel="שמירת המצב"
        cancelLabel="חזרה לקריאה"
        busy={status.busy}
        submitDisabled={nextStatus === ticket.status}
        onSubmit={submitStatus}
        onClose={() => setSheet(null)}
      >
        <ClosedSelect
          label="המצב החדש"
          options={TICKET_STATUSES.map((value) => ({
            value,
            label: TICKET_STATUS_LABELS[value],
          }))}
          value={nextStatus}
          onChange={(next) => {
            const found = TICKET_STATUSES.find((value) => value === next);
            if (found !== undefined) setNextStatus(found);
          }}
          disabled={status.busy}
        />
        <Field
          label="סיבת אי-השלמה (נדרשת רק כאשר הקריאה לא הושלמה)"
          value={incompleteReason}
          onChangeText={setIncompleteReason}
          multiline
          editable={!status.busy}
        />
        <Field
          label="הערה לתיעוד"
          value={note}
          onChangeText={setNote}
          multiline
          editable={!status.busy}
        />
        {status.error === null ? null : (
          <ErrorPanel message={status.error} reference={status.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'decision'}
        title="החלטה על קריאה שלא הושלמה"
        explanation="לביקור הבא — הקריאה חוזרת להמתין לשיבוץ; ביטול — עם סיבה שנרשמת ביומן."
        tone={decision === 'cancel' ? 'danger' : 'primary'}
        submitLabel={decision === 'cancel' ? 'ביטול הקריאה' : 'החזרה לביקור הבא'}
        cancelLabel="חזרה לקריאה"
        busy={status.busy || cancel.busy}
        submitDisabled={decision === 'cancel' && cancelReason.trim() === ''}
        onSubmit={submitDecision}
        onClose={() => setSheet(null)}
      >
        <ClosedSelect
          label="ההחלטה"
          options={[
            { value: 'next_visit', label: 'לביקור הבא' },
            { value: 'cancel', label: 'ביטול הקריאה' },
          ]}
          value={decision}
          onChange={(next) => setDecision(next === 'cancel' ? 'cancel' : 'next_visit')}
          disabled={status.busy || cancel.busy}
        />
        {decision === 'cancel' ? (
          <Field
            label="סיבת הביטול"
            value={cancelReason}
            onChangeText={setCancelReason}
            multiline
            editable={!cancel.busy}
          />
        ) : null}
        {status.error === null ? null : (
          <ErrorPanel message={status.error} reference={status.reference} />
        )}
        {cancel.error === null ? null : (
          <ErrorPanel message={cancel.error} reference={cancel.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'cancel'}
        title="ביטול הקריאה"
        explanation="יש לציין סיבה. הביטול נרשם ביומן, והלקוח רואה את הקריאה כבוטלה."
        tone="danger"
        submitLabel="ביטול הקריאה"
        cancelLabel="חזרה לקריאה"
        busy={cancel.busy}
        submitDisabled={cancelReason.trim() === ''}
        onSubmit={submitCancel}
        onClose={() => setSheet(null)}
      >
        <Field
          label="סיבת הביטול"
          value={cancelReason}
          onChangeText={setCancelReason}
          multiline
          editable={!cancel.busy}
        />
        {cancel.error === null ? null : (
          <ErrorPanel message={cancel.error} reference={cancel.reference} />
        )}
      </BottomSheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
  callRow: { flexDirection: 'row-reverse', gap: 10 },
  callItem: { flexGrow: 1, flexBasis: 0, justifyContent: 'center' },
  photoRow: { flexDirection: 'row-reverse', alignItems: 'center', gap: 10 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
