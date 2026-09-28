import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  assignSos,
  claimSos,
  closeSos,
  escalateSos,
  getSos,
  listEmployees,
  markSosArrived,
  markSosDeparted,
  updateSosStatus,
} from '@argaman/api-client';
import type { EmployeeSummary, SosDetail } from '@argaman/api-client';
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
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  SOS_STATUSES,
  SOS_STATUS_LABELS,
  SOS_TEST_CALL_EXPLANATION,
  SOS_TEST_CALL_LABEL,
  isSosClosed,
  labelFor,
} from '@argaman/shared-types';
import type { SosStatus } from '@argaman/shared-types';

import { SosBillingBlock, SurchargesBlock } from '@/components/catalog-work';
import { RaiseOverage } from '@/components/raise-overage';
import { FilterRow, FormCard, Heading, Loaded, OwnerOnly, Picker } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One emergency call, with everything that happened to it.
 *
 * The escalation journal is the point of the screen: raised, reminded,
 * escalated, claimed, resolved, line by line. Arrival is stamped separately
 * from status because it is not a state, and yet the three-hour commitment is
 * measured against it.
 */
const SOS_EVENT_LABELS: Readonly<Record<string, string>> = {
  created: 'הקריאה נפתחה',
  reminder_sent: 'נשלחה תזכורת',
  escalated_by_technician: 'הוסלמה על ידי הטכנאי',
  claimed: 'נלקחה על ידי טכנאי',
  resolved: 'הקריאה נסגרה',
  assigned: 'שויך טכנאי',
  manual_handling_required: 'התזכורות הופסקו — דורשת טיפול ידני',
  closed_without_service: 'נסגרה מנהלית ללא ביצוע',
  departed: 'הטכנאי יצא מהסניף',
  billing_decided: 'החלטת הנהלה על החיוב',
};

export default function StaffSosDetailScreen() {
  return (
    <OwnerOnly>
      <SosDetailScreen />
    </OwnerOnly>
  );
}

function SosDetailScreen() {
  const { api } = useSession();
  const { id } = useLocalSearchParams<{ id: string }>();

  const load = useCallback(async () => {
    const [call, employees] = await Promise.all([
      getSos(api, id),
      // Any active technician, senior included: an emergency at a site nobody
      // has visited is routed by a person choosing, not by a rule.
      listEmployees(api).catch(() => [] as EmployeeSummary[]),
    ]);
    return { call, employees };
  }, [api, id]);
  const state = useAsync(load, [api, id]);

  return (
    <Loaded state={state} notFound="קריאת החירום לא נמצאה.">
      {({ call, employees }) => <SosBody call={call} employees={employees} reload={state.reload} />}
    </Loaded>
  );
}

function SosBody({
  call,
  employees,
  reload,
}: {
  call: SosDetail;
  employees: EmployeeSummary[];
  reload: () => void;
}) {
  const { api, actor } = useSession();
  const router = useRouter();

  const assign = useAction();
  const claim = useAction();
  const arrived = useAction();
  const departed = useAction();
  const escalate = useAction();
  const status = useAction();
  const close = useAction();

  const [technicianId, setTechnicianId] = useState<string | null>(null);
  const [assignNote, setAssignNote] = useState('');
  const [escalateReason, setEscalateReason] = useState('');
  const [nextStatus, setNextStatus] = useState<SosStatus>(call.status);
  const [statusNote, setStatusNote] = useState('');
  const [closeReason, setCloseReason] = useState('');
  const manual = isSosClosed(call.status) ? null : (call.manual_handling_required_at ?? null);

  const late = !isSosClosed(call.status) && new Date(call.arrival_target_at).getTime() < Date.now();
  const technicians = employees.filter(
    (employee) => employee.role === 'technician' || employee.role === 'senior_technician',
  );
  // Own work on an SOS is the call the person is handling — the same test the server runs.
  const isOwnWork =
    actor !== null &&
    [
      call.assigned_employee_id,
      call.claimed_by_employee_id,
      call.escalated_to_employee_id,
    ].includes(actor.id);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>קריאת חירום · {call.site_name}</Text>
      <Badge label={labelFor(SOS_STATUS_LABELS, call.status)} />
      {call.test_mode === true ? <Badge label={SOS_TEST_CALL_LABEL} /> : null}
      {call.test_mode === true ? (
        <Text style={styles.testNote}>{SOS_TEST_CALL_EXPLANATION}</Text>
      ) : null}
      {late ? <Badge label="חלף היעד" /> : null}
      {manual === null ? null : (
        <Note>
          דורשת טיפול ידני: אף אחד לא לקח את הקריאה שלוש שעות אחרי יעד ההגעה, והתזכורות הופסקו ב־
          {formatInstant(manual)}. יש לשייך טכנאי, או לסגור את הקריאה עם סיבה.
        </Note>
      )}

      <Card onPress={() => router.push(`/staff/customers/${call.site_id}`)}>
        <Row label="נפתחה" value={formatInstant(call.requested_at)} />
        <Row
          label="תחילת ההתחייבות"
          value={
            call.commitment_starts_at === undefined ||
            call.commitment_starts_at === call.requested_at
              ? 'מרגע הפתיחה'
              : `${formatInstant(call.commitment_starts_at)} — מחוץ לחלון השירות`
          }
        />
        <Row label="יעד הגעה" value={formatInstant(call.arrival_target_at)} />
        <Row label="הגעה בפועל" value={formatInstant(call.technician_arrived_at)} />
        <Row
          label="יציאה מהסניף"
          value={
            call.technician_departed_at == null
              ? '—'
              : `${formatInstant(call.technician_departed_at)}${call.departure_source === 'management' ? ' · בהחלטת הנהלה' : ''}`
          }
        />
        {call.sos_trigger_reason_name == null ? null : (
          <Row label="סיבת הקריאה" value={call.sos_trigger_reason_name} />
        )}
        <Row label="נלקחה" value={formatInstant(call.claimed_at)} />
        <Row label="יציאה לדרך" value={formatInstant(call.en_route_at)} />
        <Row label="הוסלמה" value={formatInstant(call.escalated_at)} />
        <Row label="נסגרה" value={formatInstant(call.resolved_at)} />
        <Row label="הגעה באיחור" value={call.compensation_due ? 'כן — לידיעת ההנהלה' : '—'} />
        {call.description === null ? null : <Text style={styles.body}>{call.description}</Text>}
        <Text style={styles.hint}>לחיצה פותחת את כרטיס הסניף.</Text>
      </Card>

      {call.status === 'closed_without_service' ? (
        <Card>
          <Row label="נסגרה מנהלית" value={formatInstant(call.closed_at ?? null)} />
          <Row label="על ידי" value={orDash(call.closed_by_name ?? null)} />
          <Row label="הסיבה" value={orDash(call.closure_reason ?? null)} />
          <Row
            label="יעד ההגעה"
            value={call.arrival_target_missed === true ? 'הוחמץ — נשאר רשום' : 'לא הוחמץ'}
          />
          <Text style={styles.hint}>
            קריאה שנסגרה מנהלית לא טופלה בשטח: אין לה חיוב, ואין בה זמן עבודה או הגעה.
          </Text>
        </Card>
      ) : null}

      {call.compensation_due ? (
        <Note>
          הטכנאי הגיע אחרי יעד ההגעה. הסימון הוא דיווח להנהלה בלבד: אין פיצוי ללקוח, והחיוב אינו
          משתנה.
        </Note>
      ) : null}

      <SosBillingBlock call={call} reload={reload} />

      <Heading title="יומן הקריאה" description="מה קרה, ומתי. היומן אינו ניתן לעריכה." />
      {call.events.length === 0 ? (
        <Text style={styles.hint}>אין רישומים ליומן הזה.</Text>
      ) : (
        call.events.map((event) => (
          <Card key={`${event.occurred_at}-${event.event_type}`}>
            <Row label="מתי" value={formatInstant(event.occurred_at)} />
            <Row label="האירוע" value={labelFor(SOS_EVENT_LABELS, event.event_type)} />
            <Row
              label="מסטטוס"
              value={
                event.previous_state === null
                  ? '—'
                  : labelFor(SOS_STATUS_LABELS, event.previous_state)
              }
            />
            <Row
              label="לסטטוס"
              value={event.new_state === null ? '—' : labelFor(SOS_STATUS_LABELS, event.new_state)}
            />
            <Row label="פירוט" value={orDash(event.detail)} />
          </Card>
        ))
      )}

      <SectionTitle>פעולות</SectionTitle>

      {isSosClosed(call.status) ? null : (
        <FormCard
          title="סגירה מנהלית ללא ביצוע"
          description="לקריאה שלא תטופל בשטח — כפילות, בוטלה על ידי הלקוח, טופלה בטלפון. הסיבה חובה ונרשמת ביומן. הקריאה לא תחויב, ואם יעד ההגעה כבר עבר — זה יישאר רשום."
          action={close}
          submitLabel="סגירה מנהלית"
          tone="danger"
          onSubmit={() => {
            close.run(async () => {
              await closeSos(api, call.id, {
                reason: closeReason.trim(),
                expected_version: call.version,
              });
              reload();
            }, 'הקריאה נסגרה.');
          }}
          disabled={closeReason.trim() === ''}
        >
          <Field
            label="סיבת הסגירה (חובה)"
            value={closeReason}
            onChangeText={setCloseReason}
            multiline
            editable={!close.busy}
          />
        </FormCard>
      )}

      {isSosClosed(call.status) ? null : (
        <FormCard
          title={call.assigned_employee_id === null ? 'שיוך טכנאי' : 'שיוך מחדש'}
          description={
            call.assigned_employee_id === null
              ? 'הקריאה נפתחה בלי טכנאי, כי בסניף עוד לא היה ביקור. בחרו מי יוצא.'
              : 'העברת הקריאה לטכנאי אחר. אינה מחליפה לקיחה או הסלמה.'
          }
          action={assign}
          submitLabel="שיוך"
          onSubmit={() => {
            if (technicianId === null) return;
            assign.run(async () => {
              await assignSos(api, call.id, {
                assigned_employee_id: technicianId,
                note: optional(assignNote),
              });
              reload();
            }, 'השיוך נרשם.');
          }}
          disabled={technicianId === null}
        >
          <Picker
            label="טכנאי"
            options={technicians.map((employee) => ({
              value: employee.id,
              label: employee.full_name,
            }))}
            value={technicianId}
            onChange={setTechnicianId}
            disabled={assign.busy}
          />
          <Field
            label="הערה ליומן"
            value={assignNote}
            onChangeText={setAssignNote}
            multiline
            editable={!assign.busy}
          />
        </FormCard>
      )}

      <FormCard
        title="לקיחת הקריאה"
        description="הטכנאי שלוקח את הקריאה הופך לאחראי עליה."
        action={claim}
        submitLabel="לקיחה"
        onSubmit={() => {
          claim.run(async () => {
            await claimSos(api, call.id);
            reload();
          }, 'הקריאה נלקחה.');
        }}
      />

      <FormCard
        title="רישום הגעה"
        description="שעת ההגעה נרשמת אוטומטית ברגע הלחיצה, ונמדדת מול יעד שלוש השעות."
        action={arrived}
        submitLabel="הגעתי לסניף"
        onSubmit={() => {
          arrived.run(async () => {
            await markSosArrived(api, call.id);
            reload();
          }, 'ההגעה נרשמה.');
        }}
      />

      {call.technician_arrived_at !== null &&
      call.technician_departed_at == null &&
      !isSosClosed(call.status) ? (
        <FormCard
          title="רישום יציאה"
          description="שעת היציאה נרשמת ברגע הלחיצה. החיוב נמדד מההגעה עד היציאה; סגירת הקריאה אינה מחייבת."
          action={departed}
          submitLabel="יצאתי מהסניף"
          onSubmit={() => {
            departed.run(async () => {
              await markSosDeparted(api, call.id);
              reload();
            }, 'היציאה נרשמה.');
          }}
        />
      ) : null}

      <FormCard
        title="הסלמה"
        description="העברת הקריאה לטכנאי בכיר."
        action={escalate}
        submitLabel="הסלמה"
        tone="danger"
        onSubmit={() => {
          escalate.run(async () => {
            await escalateSos(api, call.id, { reason: optional(escalateReason) });
            reload();
          }, 'הקריאה הוסלמה.');
        }}
      >
        <Field
          label="סיבת ההסלמה"
          value={escalateReason}
          onChangeText={setEscalateReason}
          multiline
          editable={!escalate.busy}
        />
      </FormCard>

      <FormCard
        title="שינוי סטטוס"
        description="אם המעבר אינו אפשרי, תופיע הודעה שמסבירה למה."
        action={status}
        submitLabel="עדכון"
        onSubmit={() => {
          status.run(async () => {
            await updateSosStatus(api, call.id, {
              status: nextStatus,
              note: optional(statusNote),
              expected_version: call.version,
            });
            reload();
          });
        }}
        disabled={nextStatus === call.status}
      >
        <FilterRow>
          {SOS_STATUSES.filter((value) => value !== 'closed_without_service').map((value) => (
            <Chip
              key={value}
              label={SOS_STATUS_LABELS[value]}
              active={nextStatus === value}
              disabled={status.busy}
              onPress={() => setNextStatus(value)}
            />
          ))}
        </FilterRow>
        <Field
          label="הערה ליומן"
          value={statusNote}
          onChangeText={setStatusNote}
          multiline
          editable={!status.busy}
        />
      </FormCard>

      <RaiseOverage source={{ kind: 'sos_request', id: call.id }} isOwnWork={isOwnWork} />

      <SurchargesBlock kind="sos" sourceId={call.id} isOwnWork={isOwnWork} />

      <Button label="חזרה ללוח" tone="secondary" onPress={() => router.push('/staff/sos')} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  testNote: { fontSize: T.help, textAlign: 'right', color: palette.warnText, lineHeight: 20 },
});
