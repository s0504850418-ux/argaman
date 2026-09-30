import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Linking, ScrollView, StyleSheet, Text, View } from 'react-native';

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
  ActionRow,
  Badge,
  BottomSheet,
  Button,
  ClosedSelect,
  ErrorPanel,
  FactsCard,
  Field,
  ListRow,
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
  hebrewCount,
  labelFor,
} from '@argaman/shared-types';
import type { VisitStatus } from '@argaman/shared-types';

import { RaiseOverage } from '@/components/raise-overage';
import { SurchargesBlock } from '@/components/catalog-work';
import { Heading, Loaded, OwnerOnly } from '@/components/staff-ui';
import { telephoneHref } from '@/lib/crm-helpers';
import { openNavigation } from '@/lib/maps';
import { VisitCustomerResponseBlock } from '@/components/visit-customer-response';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One visit, in the entity-screen template (round 2b item 10א): what it is,
 * one card of facts, the work in it always visible, one primary act for its
 * state, and every other action a row under "עוד פעולות" opening one sheet.
 * Assignment lives here — the ticket screen points at this one (item 10ב).
 *
 * The checklists are shown and not editable: the API authorises filling one
 * in for the technician assigned to the visit, so the office reads them here
 * and fills them in nowhere.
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

const TERMINAL_TICKET = new Set(['done', 'incomplete', 'cancelled']);

/** What blocks completion, said in words — or nothing when nothing does. */
function blockingLine(visit: VisitDetail): string | null {
  if (visit.status !== 'in_progress' || visit.all_tickets_terminal) return null;
  const open = visit.tickets.filter((ticket) => !TERMINAL_TICKET.has(ticket.status)).length;
  if (open === 1) return 'נותרה קריאה אחת ללא תוצאה.';
  if (open > 1) return `נותרו ${String(open)} קריאות ללא תוצאה.`;
  return 'נותרו קריאות ללא תוצאה.';
}

type Sheet = 'assign' | 'status' | 'cancel' | null;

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

  const [sheet, setSheet] = useState<Sheet>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [nextStatus, setNextStatus] = useState<VisitStatus>(visit.status);
  const [cancelReason, setCancelReason] = useState('');

  const openSheet = (which: Exclude<Sheet, null>) => {
    assign.clear();
    status.clear();
    cancel.clear();
    setSheet(which);
  };

  const submitAssign = () => {
    if (chosen.length === 0) return;
    assign.run(async () => {
      await assignVisit(api, visit.id, {
        assignments: chosen.map((employee_id) => ({ employee_id, role_on_visit: 'primary' })),
      });
      setSheet(null);
      reload();
    }, 'השיבוץ נשמר.');
  };

  const submitStatus = () => {
    status.run(async () => {
      await updateVisitStatus(api, visit.id, {
        status: nextStatus,
        expected_version: visit.version,
      });
      setSheet(null);
      reload();
    }, 'המצב נשמר.');
  };

  const submitCancel = () => {
    cancel.run(async () => {
      await cancelVisit(api, visit.id, { reason: optional(cancelReason) });
      setSheet(null);
      onCancelled();
    }, 'הביקור בוטל.');
  };

  const blocked = blockingLine(visit);

  // תחזוקה מונעת (round 2d part 2): absent on a payload from before the
  // fields existed, which reads as none.
  const maintenanceDue = visit.maintenance_due ?? [];
  const maintenanceDone = visit.maintenance_done ?? [];

  // Who is on the visit (round 2b item 10, staff-only additive field): the
  // contact row while the work is theirs, and "שיבוץ טכנאי" only when the
  // visit is nobody's.
  const assigned = visit.assignments ?? [];
  const contactable = visit.status === 'scheduled' || visit.status === 'in_progress';
  const first = contactable ? assigned[0] : undefined;
  const firstHref = first === undefined ? null : telephoneHref(first.phone);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {/* 1. What it is: the site, the state always in words, one context line. */}
      <Text style={styles.heading}>{visit.site_name}</Text>
      <Badge label={labelFor(VISIT_STATUS_LABELS, visit.status)} />
      <Text style={styles.hint}>
        {formatIsoDateLong(visit.scheduled_date)} · {formatLocalTime(visit.scheduled_start_time)} ·{' '}
        {formatMinutes(visit.planned_duration_minutes)} · {visit.site_address}
      </Text>

      {/* 2. One card of facts; pressing it opens the site card. */}
      <FactsCard onPress={() => router.push(`/staff/customers/${visit.site_id}`)}>
        <Row
          label="טכנאי"
          value={
            assigned.length === 0
              ? 'לא שובץ'
              : assigned.map((assignment) => assignment.full_name).join(' · ')
          }
        />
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
      </FactsCard>

      {/* The contact row beside the navigation while a technician holds the
          visit; Waze first, then the phone's chooser (round 2a item 6). A
          technician without a number gets a sentence, never a dead button. */}
      {first !== undefined ? (
        <View style={styles.callRow}>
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
          <View style={styles.callItem}>
            <Button
              label="ניווט"
              tone="secondary"
              onPress={() => {
                void openNavigation(visit.site_address);
              }}
            />
          </View>
        </View>
      ) : (
        <Button
          label="ניווט"
          tone="secondary"
          onPress={() => {
            void openNavigation(visit.site_address);
          }}
        />
      )}
      {contactable
        ? assigned.slice(1).map((assignment) => {
            const href = telephoneHref(assignment.phone);
            return href === null ? (
              <Note key={assignment.employee_id}>ל{assignment.full_name} אין טלפון במערכת.</Note>
            ) : (
              <Button
                key={assignment.employee_id}
                label={`התקשר ל${assignment.full_name}`}
                tone="secondary"
                onPress={() => {
                  void Linking.openURL(href);
                }}
              />
            );
          })
        : null}

      {/* 3. Visible state, never behind a tap: the customer's answer and the
          office's "טופל" on it (round 2b item 8), the work in the visit with
          what blocks completion, and the checklists. */}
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
      {blocked === null ? null : <Note>{blocked}</Note>}
      {visit.tickets.length === 0 ? (
        <Text style={styles.hint}>אין קריאות משויכות לביקור הזה.</Text>
      ) : (
        visit.tickets.map((ticket) => (
          <ListRow
            key={ticket.id}
            title={ticket.title}
            badge={labelFor(TICKET_STATUS_LABELS, ticket.status)}
            line2={`דחיפות ${labelFor(TICKET_PRIORITY_LABELS, ticket.priority)} · תמונת סיום: ${ticket.has_after_photo ? 'יש' : 'אין'}`}
            onPress={() => router.push(`/staff/tickets/${ticket.id}`)}
          />
        ))
      )}

      {/* תחזוקה מונעת (round 2d part 2): the plan's cycles on this visit,
          read-only — the marking is the assigned technician's, in the field. */}
      <Heading
        title="תחזוקה מונעת"
        description="מה שתוכנית האתר מבקשת בביקור הזה. הסימון נעשה באפליקציית הטכנאי."
      />
      {maintenanceDue.length === 0 && maintenanceDone.length === 0 ? (
        <Text style={styles.hint}>אין בדיקות תחזוקה שמועדן הגיע בביקור הזה.</Text>
      ) : (
        <>
          {maintenanceDue.map((entry) => (
            <ListRow
              key={entry.plan_row_id}
              title={entry.equipment_label}
              badge={entry.overdue ? 'באיחור' : 'הגיע מועד'}
              badgeTone={entry.overdue ? 'sos' : 'inProgress'}
              line2={`${
                entry.quantity > 1 ? `${String(entry.quantity)} יח׳ · ` : ''
              }מועד ${formatIsoDateLong(entry.due_date)}`}
            />
          ))}
          {maintenanceDone.map((entry) => (
            <ListRow
              key={entry.plan_row_id}
              title={entry.equipment_label}
              badge="בוצע"
              badgeTone="done"
              line2={`בוצע ${formatInstant(entry.completed_at)}${
                entry.completed_by_name === null ? '' : ` · ${entry.completed_by_name}`
              }`}
              {...(entry.found_defect ? { line3: 'נמצא ליקוי' } : {})}
            />
          ))}
        </>
      )}

      <Heading
        title="בדיקות תחזוקה"
        description="הבדיקות ממולאות באפליקציית הטכנאי, על ידי הטכנאי המשובץ לביקור. המשרד קורא אותן כאן."
      />
      {checklists === null ? (
        <Note>אין לך הרשאה לקרוא בדיקות תחזוקה.</Note>
      ) : checklists.length === 0 ? (
        <Text style={styles.hint}>לא נפתחו בדיקות תחזוקה בביקור הזה.</Text>
      ) : (
        checklists.map((instance) => (
          <ListRow
            key={instance.id}
            title={instance.template_name}
            badge={instance.completed_at === null ? 'טרם הושלמה' : 'הושלמה'}
            badgeTone={instance.completed_at === null ? 'inProgress' : 'done'}
            line2={`${hebrewCount(Object.keys(instance.results).length, 'פריט אחד נרשם', 'פריטים נרשמו')} · נפתחה ${formatInstant(instance.created_at)}`}
            {...(instance.completed_at === null
              ? {}
              : { line3: `הושלמה ${formatInstant(instance.completed_at)}` })}
          />
        ))
      )}

      <SurchargesBlock kind="visit" sourceId={visit.id} isOwnWork entry="row" />

      {/* 4. One primary act, by state: a visit not yet under way gets the
          assignment; under way or done, the technician's work speaks. */}
      {assign.done === null ? null : <Text style={styles.done}>{assign.done}</Text>}
      {status.done === null ? null : <Text style={styles.done}>{status.done}</Text>}
      {visit.status === 'scheduled' && assigned.length === 0 && technicians.length > 0 ? (
        <Button label="שיבוץ טכנאי" onPress={() => openSheet('assign')} />
      ) : null}

      {/* 5. Everything else: rows, each opening one sheet. Danger last. */}
      <SectionTitle>עוד פעולות</SectionTitle>
      {technicians.length === 0 ? (
        <Note>אין טכנאים לשיבוץ.</Note>
      ) : (
        <ActionRow
          title="בחירת טכנאים לביקור"
          explanation="השינוי חל על הביקור ועל הקריאות שבו"
          onPress={() => openSheet('assign')}
        />
      )}
      <ActionRow
        title="עדכון מצב הביקור"
        explanation="כל מצב מוצע; אם המעבר אינו אפשרי, תופיע הודעה שמסבירה למה."
        onPress={() => openSheet('status')}
      />
      <RaiseOverage source={{ kind: 'visit', id: visit.id }} isOwnWork entry="row" />
      <ActionRow
        title="ביטול הביקור"
        explanation="סיבה חובה · נרשם ביומן"
        danger
        onPress={() => openSheet('cancel')}
      />

      <Button label="חזרה ללוח" tone="secondary" onPress={() => router.push('/staff/visits')} />

      <BottomSheet
        visible={sheet === 'assign'}
        title="בחירת טכנאים לביקור"
        explanation="השינוי חל על הביקור ועל הקריאות שבו. טכנאי שתסירו ממנו את הסימון יוסר מהביקור."
        submitLabel="שמירת השיבוץ"
        cancelLabel="חזרה לביקור"
        busy={assign.busy}
        submitDisabled={chosen.length === 0}
        onSubmit={submitAssign}
        onClose={() => setSheet(null)}
      >
        {chosen.length === 0 ? (
          <Note>טרם נבחרו טכנאים לשיבוץ הזה.</Note>
        ) : (
          chosen.map((employeeId) => {
            const technician = technicians.find((candidate) => candidate.id === employeeId);
            return (
              <View key={employeeId} style={styles.chosenRow}>
                <Text style={styles.title}>{technician?.full_name ?? '—'}</Text>
                <Button
                  label="הסרה"
                  tone="ghost"
                  size="sm"
                  disabled={assign.busy}
                  onPress={() =>
                    setChosen((current) => current.filter((value) => value !== employeeId))
                  }
                />
              </View>
            );
          })
        )}
        <ClosedSelect
          label="הוספת טכנאי"
          options={technicians
            .filter((technician) => !chosen.includes(technician.id))
            .map((technician) => ({ value: technician.id, label: technician.full_name }))}
          value={null}
          onChange={(next) => setChosen((current) => [...current, next])}
          placeholder="בחירת טכנאי לביקור"
          disabled={assign.busy}
        />
        {assign.error === null ? null : (
          <ErrorPanel message={assign.error} reference={assign.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'status'}
        title="עדכון מצב הביקור"
        explanation="בחרו את המצב החדש. אם המעבר אינו אפשרי, תופיע הודעה שמסבירה למה."
        submitLabel="שמירת המצב"
        cancelLabel="חזרה לביקור"
        busy={status.busy}
        submitDisabled={nextStatus === visit.status}
        onSubmit={submitStatus}
        onClose={() => setSheet(null)}
      >
        <ClosedSelect
          label="המצב החדש"
          options={VISIT_STATUSES.map((value) => ({
            value,
            label: VISIT_STATUS_LABELS[value],
          }))}
          value={nextStatus}
          onChange={(next) => {
            const found = VISIT_STATUSES.find((value) => value === next);
            if (found !== undefined) setNextStatus(found);
          }}
          disabled={status.busy}
        />
        {status.error === null ? null : (
          <ErrorPanel message={status.error} reference={status.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'cancel'}
        title="ביטול הביקור"
        explanation="יש לציין סיבה. היא נשמרת בביקור וביומן הפעולות; הלקוח רואה שהביקור בוטל, לא את הסיבה."
        tone="danger"
        submitLabel="ביטול הביקור"
        cancelLabel="חזרה לביקור"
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
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
  callRow: { flexDirection: 'row-reverse', gap: 10 },
  callItem: { flexGrow: 1, flexBasis: 0, justifyContent: 'center' },
  chosenRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
