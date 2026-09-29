import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Alert, ScrollView, StyleSheet, Text } from 'react-native';

import {
  assignVisit,
  cancelVisit,
  getVisit,
  listEmployees,
  listVisitChecklists,
  resolveVisitChangeRequest,
  updateVisitStatus,
} from '@argaman/api-client';
import type { ChecklistInstance, EmployeeSummary, VisitDetail } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Chip,
  ErrorPanel,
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
  TICKET_PRIORITY_LABELS,
  TICKET_STATUS_LABELS,
  VISIT_STATUSES,
  VISIT_STATUS_LABELS,
  labelFor,
} from '@argaman/shared-types';
import type { VisitStatus } from '@argaman/shared-types';

import { RaiseOverage } from '@/components/raise-overage';
import { SurchargesBlock } from '@/components/catalog-work';
import { FilterRow, FormCard, Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { openNavigation } from '@/lib/maps';
import { VisitCustomerResponseBlock } from '@/components/visit-customer-response';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One visit: the work on it, who is going, and the checklists filled in
 * there. The checklists are shown and not editable: the API authorises
 * filling one in for the technician assigned to the visit, so the office
 * reads them here and fills them in nowhere.
 */
interface VisitPage {
  visit: VisitDetail;
  checklists: ChecklistInstance[] | null;
  technicians: EmployeeSummary[];
}

export default function StaffVisitScreen() {
  return (
    <OwnerOnly>
      <VisitDetailScreen />
    </OwnerOnly>
  );
}

function VisitDetailScreen() {
  const { api } = useSession();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();

  const load = useCallback(async (): Promise<VisitPage> => {
    const visit = await getVisit(api, id);
    const [checklists, technicians] = await Promise.all([
      listVisitChecklists(api, id).catch(() => null),
      listEmployees(api, { role: 'technician' }).catch(() => [] as EmployeeSummary[]),
    ]);
    return { visit, checklists, technicians };
  }, [api, id]);
  const state = useAsync(load, [api, id]);

  return (
    <Loaded state={state} notFound="הביקור לא נמצא.">
      {(page) => <VisitBody page={page} reload={state.reload} onCancelled={() => router.back()} />}
    </Loaded>
  );
}

function VisitBody({
  page,
  reload,
  onCancelled,
}: {
  page: VisitPage;
  reload: () => void;
  onCancelled: () => void;
}) {
  const { api } = useSession();
  const router = useRouter();
  const { visit, checklists, technicians } = page;

  const assign = useAction();
  const status = useAction();
  const cancel = useAction();
  const resolveChange = useAction();

  const [chosen, setChosen] = useState<string[]>([]);
  const [nextStatus, setNextStatus] = useState<VisitStatus>(visit.status);
  const [cancelReason, setCancelReason] = useState('');

  const submitAssign = () => {
    if (chosen.length === 0) return;
    assign.run(async () => {
      await assignVisit(api, visit.id, {
        assignments: chosen.map((employee_id) => ({ employee_id, role_on_visit: 'primary' })),
      });
      reload();
    }, 'השיבוץ נשמר.');
  };

  const submitStatus = () => {
    status.run(async () => {
      await updateVisitStatus(api, visit.id, {
        status: nextStatus,
        expected_version: visit.version,
      });
      reload();
    });
  };

  const confirmCancel = () => {
    Alert.alert('ביטול הביקור', 'לבטל את הביקור? הביטול נשמר יחד עם הסיבה.', [
      { text: 'חזרה', style: 'cancel' },
      {
        text: 'ביטול הביקור',
        style: 'destructive',
        onPress: () => {
          cancel.run(async () => {
            await cancelVisit(api, visit.id, { reason: optional(cancelReason) });
            onCancelled();
          }, 'הביקור בוטל.');
        },
      },
    ]);
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>
        {visit.site_name} · {formatIsoDateLong(visit.scheduled_date)}
      </Text>
      <Text style={styles.hint}>{visit.site_address}</Text>
      <Badge label={labelFor(VISIT_STATUS_LABELS, visit.status)} />
      {/* Waze first, then the phone's chooser (owner instruction, round 2a item 6, 2026-09-29). */}
      <Button
        label="ניווט"
        tone="secondary"
        onPress={() => {
          void openNavigation(visit.site_address);
        }}
      />

      <Card onPress={() => router.push(`/staff/customers/${visit.site_id}`)}>
        <Row label="שעת התחלה" value={formatLocalTime(visit.scheduled_start_time)} />
        <Row label="משך מתוכנן" value={formatMinutes(visit.planned_duration_minutes)} />
        <Row label="התחלה בפועל" value={formatInstant(visit.actual_start_at)} />
        <Row label="סיום בפועל" value={formatInstant(visit.actual_end_at)} />
        <Row label="כל הקריאות נסגרו" value={visit.all_tickets_terminal ? 'כן' : 'לא'} />
        {visit.status === 'cancelled' ? (
          <>
            <Row label="בוטל" value={formatInstant(visit.cancelled_at ?? null)} />
            <Row label="סיבת הביטול" value={orDash(visit.cancelled_reason ?? null)} />
          </>
        ) : null}
        <Text style={styles.hint}>לחיצה פותחת את כרטיס הסניף.</Text>
      </Card>

      {/* The customer's answer (round 2a item 8), and the office's "טופל" on
          an open change request (round 2b item 8). */}
      {visit.customer_response == null ? null : (
        <VisitCustomerResponseBlock
          response={visit.customer_response}
          busy={resolveChange.busy}
          onResolve={(note) => {
            resolveChange.run(async () => {
              await resolveVisitChangeRequest(api, visit.id, { note });
              reload();
            }, 'הבקשה סומנה כטופלה.');
          }}
        />
      )}
      {resolveChange.error === null ? null : (
        <ErrorPanel message={resolveChange.error} reference={resolveChange.reference} />
      )}
      {resolveChange.done === null ? null : <Note>{resolveChange.done}</Note>}

      <SectionTitle>העבודה בביקור</SectionTitle>
      {visit.tickets.length === 0 ? (
        <Text style={styles.hint}>אין קריאות משויכות לביקור הזה.</Text>
      ) : (
        visit.tickets.map((ticket) => (
          <Card key={ticket.id} onPress={() => router.push(`/staff/tickets/${ticket.id}`)}>
            <Text style={styles.title}>{ticket.title}</Text>
            <Row label="דחיפות" value={labelFor(TICKET_PRIORITY_LABELS, ticket.priority)} />
            <Row label="תמונת סיום" value={ticket.has_after_photo ? 'יש' : 'אין'} />
            <Badge label={labelFor(TICKET_STATUS_LABELS, ticket.status)} />
          </Card>
        ))
      )}

      <Heading
        title="רשימות בדיקה"
        description="הרשימות ממולאות באפליקציית הטכנאי, על ידי הטכנאי המשובץ לביקור. המשרד קורא אותן כאן."
      />
      {checklists === null ? (
        <Note>אין לך הרשאה לקרוא רשימות בדיקה.</Note>
      ) : checklists.length === 0 ? (
        <Text style={styles.hint}>לא נפתחו רשימות בדיקה בביקור הזה.</Text>
      ) : (
        checklists.map((instance) => (
          <Card key={instance.id}>
            <Text style={styles.title}>{instance.template_name}</Text>
            <Row label="פריטים שנרשמו" value={String(Object.keys(instance.results).length)} />
            <Row
              label="הושלמה"
              value={instance.completed_at === null ? 'טרם' : formatInstant(instance.completed_at)}
            />
            <Row label="נפתחה" value={formatInstant(instance.created_at)} />
          </Card>
        ))
      )}

      <Heading title="פעולות" />

      {technicians.length === 0 ? (
        <Note>אין טכנאים לשיבוץ.</Note>
      ) : (
        <FormCard
          title="שיבוץ טכנאים"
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
        title="שינוי סטטוס הביקור"
        description="בחרו את המצב החדש. אם המעבר אינו אפשרי, תופיע הודעה שמסבירה למה."
        action={status}
        submitLabel="עדכון"
        onSubmit={submitStatus}
        disabled={nextStatus === visit.status}
      >
        <FilterRow>
          {VISIT_STATUSES.map((value) => (
            <Chip
              key={value}
              label={VISIT_STATUS_LABELS[value]}
              active={nextStatus === value}
              disabled={status.busy}
              onPress={() => setNextStatus(value)}
            />
          ))}
        </FilterRow>
      </FormCard>

      <FormCard
        title="ביטול הביקור"
        description="המשרד יכול לבטל ביקור בכל עת. הסיבה נשמרת בביקור ומופיעה בו וביומן הפעולות; הלקוח רואה שהביקור בוטל, לא את הסיבה."
        action={cancel}
        submitLabel="ביטול הביקור"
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

      <RaiseOverage source={{ kind: 'visit', id: visit.id }} isOwnWork />
      <SurchargesBlock kind="visit" sourceId={visit.id} isOwnWork />

      <Button label="חזרה ללוח" tone="secondary" onPress={() => router.push('/staff/visits')} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
});
