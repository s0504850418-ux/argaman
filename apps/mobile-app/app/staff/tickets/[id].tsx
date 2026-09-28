import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Alert, ScrollView, StyleSheet, Text } from 'react-native';

import {
  assignVisit,
  cancelTicket,
  getSite,
  getTicket,
  getVisit,
  listEmployees,
  listTicketAttachments,
  updateTicketStatus,
} from '@argaman/api-client';
import type {
  EmployeeSummary,
  SiteSummary,
  TicketAttachmentSummary,
  TicketSummary,
  VisitDetail,
} from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Chip,
  Field,
  Note,
  Row,
  SectionTitle,
  formatInstant,
  formatIsoDateLong,
  formatLocalTime,
  formatMinutes,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  ATTACHMENT_TAG_LABELS,
  TICKET_PRIORITY_LABELS,
  TICKET_STATUSES,
  TICKET_STATUS_LABELS,
  UPLOAD_STATUS_LABELS,
  VISIT_STATUS_LABELS,
  labelFor,
} from '@argaman/shared-types';
import type { TicketStatus } from '@argaman/shared-types';

import { RaiseOverage } from '@/components/raise-overage';
import { SurchargesBlock, TicketCatalogBlock } from '@/components/catalog-work';
import { FilterRow, FormCard, Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { optional, siteLabel, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One ticket, with the things the office does to it: move it along, put
 * technicians on its visit, cancel it.
 *
 * The state machine is not repeated here. Every status is offered and the
 * server decides which move is legal, because STATE_MACHINES.md section 1 is
 * enforced in one place and a copy in the interface would be a second opinion.
 */
interface TicketPage {
  ticket: TicketSummary;
  attachments: TicketAttachmentSummary[];
  visit: VisitDetail | null;
  technicians: EmployeeSummary[];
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
    const [attachments, visit, technicians, site] = await Promise.all([
      listTicketAttachments(api, id).catch(() => [] as TicketAttachmentSummary[]),
      ticket.visit_id === null
        ? Promise.resolve(null)
        : getVisit(api, ticket.visit_id).catch(() => null),
      listEmployees(api, { role: 'technician' }).catch(() => [] as EmployeeSummary[]),
      getSite(api, ticket.site_id).catch(() => null),
    ]);
    return { ticket, attachments, visit, technicians, site };
  }, [api, id]);
  const state = useAsync(load, [api, id]);

  return (
    <Loaded state={state} notFound="הקריאה לא נמצאה.">
      {(page) => <TicketBody page={page} reload={state.reload} onCancelled={() => router.back()} />}
    </Loaded>
  );
}

function TicketBody({
  page,
  reload,
  onCancelled,
}: {
  page: TicketPage;
  reload: () => void;
  onCancelled: () => void;
}) {
  const { api } = useSession();
  const router = useRouter();
  const { ticket, attachments, visit, technicians, site } = page;

  const status = useAction();
  const assign = useAction();
  const cancel = useAction();

  const [nextStatus, setNextStatus] = useState<TicketStatus>(ticket.status);
  const [incompleteReason, setIncompleteReason] = useState('');
  const [note, setNote] = useState('');
  const [chosen, setChosen] = useState<string[]>([]);
  const [cancelReason, setCancelReason] = useState('');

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
      reload();
    });
  };

  const submitAssign = () => {
    if (visit === null || chosen.length === 0) return;
    assign.run(async () => {
      // The complete set, as the API takes it: a removal is expressed by absence.
      await assignVisit(api, visit.id, {
        assignments: chosen.map((employee_id) => ({ employee_id, role_on_visit: 'primary' })),
      });
      reload();
    }, 'השיבוץ נשמר.');
  };

  const confirmCancel = () => {
    Alert.alert('ביטול הקריאה', 'לבטל את הקריאה?', [
      { text: 'חזרה', style: 'cancel' },
      {
        text: 'ביטול הקריאה',
        style: 'destructive',
        onPress: () => {
          cancel.run(async () => {
            await cancelTicket(api, ticket.id, { reason: optional(cancelReason) });
            onCancelled();
          }, 'הקריאה בוטלה.');
        },
      },
    ]);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{ticket.title}</Text>
      <Badge label={labelFor(TICKET_STATUS_LABELS, ticket.status)} />

      <Card
        {...(site === null ? {} : { onPress: () => router.push(`/staff/customers/${site.id}`) })}
      >
        <Row label="סניף" value={site === null ? '—' : siteLabel(site)} />
        <Row label="דחיפות" value={labelFor(TICKET_PRIORITY_LABELS, ticket.priority)} />
        <Row label="נפתחה" value={formatInstant(ticket.created_at)} />
        {ticket.incomplete_reason === null ? null : (
          <Row label="סיבת אי-השלמה" value={ticket.incomplete_reason} />
        )}
        {ticket.description === null ? null : <Text style={styles.body}>{ticket.description}</Text>}
      </Card>

      <SectionTitle>קבצים מצורפים</SectionTitle>
      {attachments.length === 0 ? (
        <Text style={styles.hint}>אין קבצים מצורפים לקריאה זו.</Text>
      ) : (
        attachments.map((attachment) => (
          <Card key={attachment.id}>
            <Row label="סוג" value={labelFor(ATTACHMENT_TAG_LABELS, attachment.tag)} />
            <Row label="קובץ" value={attachment.file_type} />
            <Row
              label="מצב העלאה"
              value={labelFor(UPLOAD_STATUS_LABELS, attachment.upload_status)}
            />
            <Row label="נוצר" value={formatInstant(attachment.created_at)} />
          </Card>
        ))
      )}

      {visit === null ? null : (
        <>
          <SectionTitle>הביקור</SectionTitle>
          <Card onPress={() => router.push(`/staff/visits/${visit.id}`)}>
            <Row
              label="מועד"
              value={`${formatIsoDateLong(visit.scheduled_date)} · ${formatLocalTime(visit.scheduled_start_time)}`}
            />
            <Row label="סניף" value={`${visit.site_name} · ${visit.site_address}`} />
            <Row label="משך מתוכנן" value={formatMinutes(visit.planned_duration_minutes)} />
            <Row label="התחלה בפועל" value={formatInstant(visit.actual_start_at)} />
            <Row label="סיום בפועל" value={formatInstant(visit.actual_end_at)} />
            <Badge label={labelFor(VISIT_STATUS_LABELS, visit.status)} />
          </Card>
        </>
      )}

      <Heading title="פעולות" />

      <FormCard
        title="שינוי סטטוס"
        description="בחרו את המצב החדש. אם המעבר אינו אפשרי, תופיע הודעה שמסבירה למה."
        action={status}
        submitLabel="עדכון"
        onSubmit={submitStatus}
        disabled={nextStatus === ticket.status}
      >
        <FilterRow>
          {TICKET_STATUSES.map((value) => (
            <Chip
              key={value}
              label={TICKET_STATUS_LABELS[value]}
              active={nextStatus === value}
              disabled={status.busy}
              onPress={() => setNextStatus(value)}
            />
          ))}
        </FilterRow>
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
      </FormCard>

      {visit === null ? (
        <Note>
          הקריאה אינה משויכת לביקור, ולכן אין למי לשבץ טכנאים. שיוך לביקור מתבצע בעת פתיחת הקריאה או
          בלוח הביקורים.
        </Note>
      ) : technicians.length === 0 ? (
        <Note>אין טכנאים לשיבוץ.</Note>
      ) : (
        <FormCard
          title={`שיבוץ טכנאים לביקור ב־${formatIsoDateLong(visit.scheduled_date)}`}
          description="סמנו את כל הטכנאים שיהיו בביקור. טכנאי שתסירו ממנו את הסימון יוסר מהביקור."
          action={assign}
          submitLabel="שיבוץ"
          onSubmit={submitAssign}
          disabled={chosen.length === 0}
        >
          <FilterRow>
            {technicians.map((technician) => (
              <Chip
                key={technician.id}
                label={technician.full_name}
                active={chosen.includes(technician.id)}
                disabled={assign.busy}
                onPress={() =>
                  setChosen((current) =>
                    current.includes(technician.id)
                      ? current.filter((value) => value !== technician.id)
                      : [...current, technician.id],
                  )
                }
              />
            ))}
          </FilterRow>
        </FormCard>
      )}

      <FormCard
        title="ביטול הקריאה"
        description="אם אי אפשר לבטל את הקריאה, תופיע הודעה שמסבירה למה."
        action={cancel}
        submitLabel="ביטול הקריאה"
        onSubmit={confirmCancel}
        tone="danger"
      >
        <Field
          label="סיבת הביטול"
          value={cancelReason}
          onChangeText={setCancelReason}
          multiline
          editable={!cancel.busy}
        />
      </FormCard>

      <RaiseOverage source={{ kind: 'ticket', id: ticket.id }} isOwnWork />

      <TicketCatalogBlock ticket={ticket} mayPlan reload={reload} />
      <SurchargesBlock kind="ticket" sourceId={ticket.id} isOwnWork />

      <Button label="חזרה לרשימה" tone="secondary" onPress={() => router.push('/staff/tickets')} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
});
