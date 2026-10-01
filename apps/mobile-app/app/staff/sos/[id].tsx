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
import type { EmployeeSummary, SosDetail, SosEvent } from '@argaman/api-client';
import {
  ActionRow,
  Badge,
  BottomSheet,
  Button,
  Card,
  ClosedSelect,
  CollapsedRow,
  ErrorPanel,
  Field,
  Note,
  Row,
  SectionTitle,
  formatInstant,
  formatInstantTime,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  SOS_STATUSES,
  SOS_STATUS_LABELS,
  SOS_TEST_CALL_EXPLANATION,
  SOS_TEST_CALL_LABEL,
  hebrewCount,
  isSosClosed,
  labelFor,
} from '@argaman/shared-types';
import type { SosStatus } from '@argaman/shared-types';

import { SosBillingBlock, SurchargesBlock } from '@/components/catalog-work';
import { RaiseOverage } from '@/components/raise-overage';
import { Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';
import type { ActionState } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One emergency call, in the entity template (round 2c): the facts on the
 * screen, every act a row opening one sheet, and the journal folded into one
 * row that says how much it holds. Arrival is stamped separately from status
 * because it is not a state, and yet the three-hour commitment is measured
 * against it.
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

/** The refusal or the confirmation an action ended with, under its row. */
function Outcome({ action }: { action: ActionState }) {
  return (
    <>
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
      {action.done === null ? null : <Text style={styles.done}>{action.done}</Text>}
    </>
  );
}

/**
 * The journal, one line per event — except the reminders, which collapse to
 * one line counting them, kept at the place of the last one. Nothing is
 * deleted: every event stays in the data, and every substantial event keeps
 * its own line.
 */
function journalLines(events: readonly SosEvent[]): string[] {
  const reminders = events.filter((event) => event.event_type === 'reminder_sent');
  const last = reminders[reminders.length - 1];
  return events.flatMap((event) => {
    if (event.event_type === 'reminder_sent') {
      if (event !== last) return [];
      return [
        reminders.length === 1
          ? `${formatInstant(event.occurred_at)} · נשלחה תזכורת אחת`
          : `נשלחו ${hebrewCount(reminders.length, 'תזכורת אחת', 'תזכורות')}, האחרונה ${formatInstantTime(event.occurred_at)}`,
      ];
    }
    const label = labelFor(SOS_EVENT_LABELS, event.event_type);
    const detail = event.detail === null || event.detail === '' ? '' : ` — ${event.detail}`;
    return [`${formatInstant(event.occurred_at)} · ${label}${detail}`];
  });
}

type Sheet = 'assign' | 'claim' | 'arrived' | 'departed' | 'status' | 'escalate' | 'close' | null;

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

  const [sheet, setSheet] = useState<Sheet>(null);
  const [technicianId, setTechnicianId] = useState<string | null>(null);
  const [assignNote, setAssignNote] = useState('');
  const [escalateReason, setEscalateReason] = useState('');
  const [nextStatus, setNextStatus] = useState<SosStatus>(call.status);
  const [statusNote, setStatusNote] = useState('');
  const [closeReason, setCloseReason] = useState('');
  const manual = isSosClosed(call.status) ? null : (call.manual_handling_required_at ?? null);
  const closed = isSosClosed(call.status);

  const openSheet = (which: Exclude<Sheet, null>) => {
    for (const action of [assign, claim, arrived, departed, escalate, status, close]) {
      action.clear();
    }
    setSheet(which);
  };

  const late = !closed && new Date(call.arrival_target_at).getTime() < Date.now();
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

  const mayDepart =
    call.technician_arrived_at !== null && call.technician_departed_at == null && !closed;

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

      <SosBillingBlock call={call} reload={reload} entry="row" />

      <SectionTitle>פעולות</SectionTitle>
      <Outcome action={assign} />
      <Outcome action={claim} />
      <Outcome action={arrived} />
      <Outcome action={departed} />
      <Outcome action={status} />
      <Outcome action={escalate} />
      <Outcome action={close} />

      {closed ? null : (
        <ActionRow
          title={call.assigned_employee_id === null ? 'שיוך טכנאי' : 'שיוך מחדש'}
          explanation="בחירת מי יוצא לקריאה · נרשם ביומן"
          onPress={() => openSheet('assign')}
        />
      )}
      <ActionRow
        title="לקיחת הקריאה"
        explanation="מי שלוקח הופך לאחראי על הקריאה"
        onPress={() => openSheet('claim')}
      />
      <ActionRow
        title="רישום הגעה"
        explanation="שעת ההגעה נרשמת ברגע הלחיצה"
        onPress={() => openSheet('arrived')}
      />
      {mayDepart ? (
        <ActionRow
          title="רישום יציאה"
          explanation="החיוב נמדד מההגעה עד היציאה"
          onPress={() => openSheet('departed')}
        />
      ) : null}
      <ActionRow
        title="שינוי סטטוס"
        explanation="כל מצב מוצע; מעבר לא אפשרי יוסבר"
        onPress={() => openSheet('status')}
      />
      <ActionRow
        title="הסלמה"
        explanation="העברת הקריאה לטכנאי בכיר"
        onPress={() => openSheet('escalate')}
      />
      <RaiseOverage
        source={{ kind: 'sos_request', id: call.id }}
        isOwnWork={isOwnWork}
        entry="row"
      />
      {closed ? null : (
        <ActionRow
          title="סגירה מנהלית ללא ביצוע"
          explanation="לקריאה שלא תטופל בשטח · סיבה חובה"
          danger
          onPress={() => openSheet('close')}
        />
      )}

      <SurchargesBlock kind="sos" sourceId={call.id} isOwnWork={isOwnWork} entry="row" />

      {/* The treatment stage (finding 4): management reads, never writes. */}
      {call.treated_at == null ? (
        call.technician_arrived_at !== null && !isSosClosed(call.status) ? (
          <Note>הטיפול טרם תועד על ידי הטכנאי.</Note>
        ) : null
      ) : (
        <Card>
          <Heading title="טיפול" description="תועד על ידי המטפל בקריאה. לקריאה בלבד." />
          <Row
            label={call.treatment_completed === true ? 'טופל' : 'לא הושלם'}
            value={formatInstant(call.treated_at)}
          />
          {call.treated_by_name == null ? null : (
            <Row label="תועד על ידי" value={call.treated_by_name} />
          )}
          {call.treatment_note == null ? null : <Row label="מה טופל" value={call.treatment_note} />}
          {call.treatment_incomplete_reason == null ? null : (
            <Row label="סיבת אי-ההשלמה" value={call.treatment_incomplete_reason} />
          )}
        </Card>
      )}

      <Heading title="יומן הקריאה" description="מה קרה, ומתי. היומן אינו ניתן לעריכה." />
      {call.events.length === 0 ? (
        <Text style={styles.hint}>אין רישומים ליומן הזה.</Text>
      ) : (
        <CollapsedRow title={`יומן אירועים (${String(call.events.length)})`}>
          {journalLines(call.events).map((line, index) => (
            <Text key={`${String(index)}-${line}`} style={styles.journalLine}>
              {line}
            </Text>
          ))}
        </CollapsedRow>
      )}

      <Button label="חזרה ללוח" tone="secondary" onPress={() => router.push('/staff/sos')} />

      <BottomSheet
        visible={sheet === 'assign'}
        title={call.assigned_employee_id === null ? 'שיוך טכנאי' : 'שיוך מחדש'}
        explanation={
          call.assigned_employee_id === null
            ? 'הקריאה נפתחה בלי טכנאי, כי בסניף עוד לא היה ביקור — בחרו מי יוצא.'
            : 'העברת הקריאה לטכנאי אחר; אינה מחליפה לקיחה או הסלמה.'
        }
        submitLabel="שיוך"
        cancelLabel="חזרה לקריאה"
        busy={assign.busy}
        submitDisabled={technicianId === null}
        onSubmit={() => {
          if (technicianId === null) return;
          assign.run(async () => {
            await assignSos(api, call.id, {
              assigned_employee_id: technicianId,
              note: optional(assignNote),
            });
            setSheet(null);
            reload();
          }, 'השיוך נרשם.');
        }}
        onClose={() => setSheet(null)}
      >
        <ClosedSelect
          label="טכנאי"
          options={technicians.map((employee) => ({
            value: employee.id,
            label: employee.full_name,
          }))}
          value={technicianId}
          onChange={setTechnicianId}
          placeholder="בחירת טכנאי"
          searchable
          disabled={assign.busy}
        />
        <Field
          label="הערה ליומן"
          value={assignNote}
          onChangeText={setAssignNote}
          multiline
          editable={!assign.busy}
        />
        {assign.error === null ? null : (
          <ErrorPanel message={assign.error} reference={assign.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'claim'}
        title="לקיחת הקריאה"
        explanation="הטכנאי שלוקח את הקריאה הופך לאחראי עליה."
        submitLabel="לקיחת הקריאה"
        cancelLabel="חזרה לקריאה"
        busy={claim.busy}
        onSubmit={() => {
          claim.run(async () => {
            await claimSos(api, call.id);
            setSheet(null);
            reload();
          }, 'הקריאה נלקחה.');
        }}
        onClose={() => setSheet(null)}
      >
        {claim.error === null ? null : (
          <ErrorPanel message={claim.error} reference={claim.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'arrived'}
        title="רישום הגעה"
        explanation="שעת ההגעה נרשמת ברגע הלחיצה, ונמדדת מול יעד שלוש השעות."
        submitLabel="הגעתי לסניף"
        cancelLabel="חזרה לקריאה"
        busy={arrived.busy}
        onSubmit={() => {
          arrived.run(async () => {
            await markSosArrived(api, call.id);
            setSheet(null);
            reload();
          }, 'ההגעה נרשמה.');
        }}
        onClose={() => setSheet(null)}
      >
        {arrived.error === null ? null : (
          <ErrorPanel message={arrived.error} reference={arrived.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'departed'}
        title="רישום יציאה"
        explanation="שעת היציאה נרשמת ברגע הלחיצה; החיוב נמדד מההגעה עד היציאה."
        submitLabel="יצאתי מהסניף"
        cancelLabel="חזרה לקריאה"
        busy={departed.busy}
        onSubmit={() => {
          departed.run(async () => {
            await markSosDeparted(api, call.id);
            setSheet(null);
            reload();
          }, 'היציאה נרשמה.');
        }}
        onClose={() => setSheet(null)}
      >
        {departed.error === null ? null : (
          <ErrorPanel message={departed.error} reference={departed.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'status'}
        title="שינוי סטטוס"
        explanation="אם המעבר אינו אפשרי, תופיע הודעה שמסבירה למה."
        submitLabel="שמירת המצב"
        cancelLabel="חזרה לקריאה"
        busy={status.busy}
        submitDisabled={nextStatus === call.status}
        onSubmit={() => {
          status.run(async () => {
            await updateSosStatus(api, call.id, {
              status: nextStatus,
              note: optional(statusNote),
              expected_version: call.version,
            });
            setSheet(null);
            reload();
          });
        }}
        onClose={() => setSheet(null)}
      >
        <ClosedSelect
          label="המצב החדש"
          options={SOS_STATUSES.filter((value) => value !== 'closed_without_service').map(
            (value) => ({ value, label: SOS_STATUS_LABELS[value] }),
          )}
          value={nextStatus}
          onChange={(next) => {
            const found = SOS_STATUSES.find((value) => value === next);
            if (found !== undefined) setNextStatus(found);
          }}
          disabled={status.busy}
        />
        <Field
          label="הערה ליומן"
          value={statusNote}
          onChangeText={setStatusNote}
          multiline
          editable={!status.busy}
        />
        {status.error === null ? null : (
          <ErrorPanel message={status.error} reference={status.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'escalate'}
        title="הסלמה"
        explanation="העברת הקריאה לטכנאי בכיר."
        tone="danger"
        submitLabel="הסלמה"
        cancelLabel="חזרה לקריאה"
        busy={escalate.busy}
        onSubmit={() => {
          escalate.run(async () => {
            await escalateSos(api, call.id, { reason: optional(escalateReason) });
            setSheet(null);
            reload();
          }, 'הקריאה הוסלמה.');
        }}
        onClose={() => setSheet(null)}
      >
        <Field
          label="סיבת ההסלמה"
          value={escalateReason}
          onChangeText={setEscalateReason}
          multiline
          editable={!escalate.busy}
        />
        {escalate.error === null ? null : (
          <ErrorPanel message={escalate.error} reference={escalate.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'close'}
        title="סגירה מנהלית ללא ביצוע"
        explanation="לקריאה שלא תטופל בשטח — הסיבה חובה, נרשמת ביומן, והקריאה לא תחויב."
        tone="danger"
        submitLabel="סגירה מנהלית"
        cancelLabel="חזרה לקריאה"
        busy={close.busy}
        submitDisabled={closeReason.trim() === ''}
        onSubmit={() => {
          close.run(async () => {
            await closeSos(api, call.id, {
              reason: closeReason.trim(),
              expected_version: call.version,
            });
            setSheet(null);
            reload();
          }, 'הקריאה נסגרה.');
        }}
        onClose={() => setSheet(null)}
      >
        <Field
          label="סיבת הסגירה (חובה)"
          value={closeReason}
          onChangeText={setCloseReason}
          multiline
          editable={!close.busy}
        />
        {close.error === null ? null : (
          <ErrorPanel message={close.error} reference={close.reference} />
        )}
      </BottomSheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  journalLine: { fontSize: T.help, textAlign: 'right', opacity: 0.8, lineHeight: 19 },
  testNote: { fontSize: T.help, textAlign: 'right', color: palette.warnText, lineHeight: 20 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
