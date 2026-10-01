import { useCallback, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  ApiClientError,
  assignSos,
  claimSos,
  escalateSos,
  getSos,
  getTeamDirectory,
  markSosArrived,
  markSosDeparted,
  recordSosTreatment,
  updateSosStatus,
} from '@argaman/api-client';
import type { SosSummary, TeamDirectoryEntry } from '@argaman/api-client';
import {
  SOS_LIVE_ONLY_MESSAGE,
  isCurrentSosHandler,
  missedArrivalTarget,
  minutesToArrivalTarget,
  resolveConfirmation,
  sosFieldActions,
  sosTimeline,
} from '@argaman/client-core';
import {
  Badge,
  BottomSheet,
  Button,
  Card,
  ClosedSelect,
  ConfirmDialog,
  ErrorPanel,
  Field,
  Loading,
  Note,
  Row,
  SectionTitle,
  displayMessage,
  errorReference,
  formatInstant,
  isOffline,
  newClientChangeId,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  SOS_ARRIVAL_SLA_HOURS,
  SOS_STATUS_LABELS,
  isSosClosed,
  labelFor,
} from '@argaman/shared-types';

import { SurchargesBlock } from '@/components/catalog-work';
import { RaiseOverage } from '@/components/raise-overage';
import { openNavigation } from '@/lib/maps';
import { useOffline } from '@/lib/offline';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One emergency, worked from the phone.
 *
 * Every button is offered by `sosFieldActions`, which asks the permission
 * matrix and the SOS state machine exactly as the server does, so a button
 * that would be refused is not shown and the reason is. The server still
 * decides; its refusal is displayed, and a call that moved underneath the
 * screen is reloaded rather than overwritten (`expected_version`).
 *
 * Live-only, all of it. Escalation is out of offline scope by name
 * (OFFLINE_SYNC_SPEC.md section 1) and the rest tells the office who has the
 * call, which is worthless late. Without a connection the buttons are disabled
 * and the screen says why; nothing is put in the offline queue.
 */
export default function FieldSosScreen() {
  const { api, actor } = useSession();
  const { online } = useOffline();
  const params = useLocalSearchParams<{ id: string }>();
  const sosId = params.id;

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [escalating, setEscalating] = useState(false);
  const [reason, setReason] = useState('');
  // The pass-on (DECISIONS.md section 3, amended 2026-09-29): the assigned
  // technician hands their still-open call to a colleague from the team list.
  const [passing, setPassing] = useState(false);
  const [colleagues, setColleagues] = useState<TeamDirectoryEntry[] | null>(null);
  const [colleaguesError, setColleaguesError] = useState<string | null>(null);
  const [passTarget, setPassTarget] = useState<TeamDirectoryEntry | null>(null);
  const [passNote, setPassNote] = useState('');
  const [confirmingPass, setConfirmingPass] = useState(false);
  // The app's own windows (round 2b item 5), never the system's Alert.
  const [confirmingResolve, setConfirmingResolve] = useState(false);
  const [confirmingEscalate, setConfirmingEscalate] = useState(false);
  // The treatment stage (finding 4, 2026-10-01): opens by itself with the
  // arrival; a later correction reopens it and appends a newer record.
  const [treatNote, setTreatNote] = useState('');
  const [treatOutcome, setTreatOutcome] = useState<'done' | 'incomplete'>('done');
  const [treatReason, setTreatReason] = useState('');
  const [editingTreatment, setEditingTreatment] = useState(false);

  const load = useCallback(() => getSos(api, sosId), [api, sosId]);
  const state = useAsync(load, [api, sosId]);

  if (state.loading) return <Loading />;

  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={
            isOffline(state.cause)
              ? SOS_LIVE_ONLY_MESSAGE
              : (state.error ?? 'קריאת החירום לא נמצאה.')
          }
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const sos = state.data;
  const actions = sosFieldActions(sos, actor);
  const steps = sosTimeline(sos);
  const left = minutesToArrivalTarget(sos, new Date());
  const disabled = busy || !online;

  const act = (done: string, work: () => Promise<SosSummary>) => {
    if (busy) return;
    if (!online) {
      setError(SOS_LIVE_ONLY_MESSAGE);
      return;
    }
    setBusy(true);
    setError(null);
    setReference(null);
    setNotice(null);

    work()
      .then(() => {
        setNotice(done);
        setEscalating(false);
        setReason('');
        state.reload();
      })
      .catch((thrown: unknown) => {
        setError(isOffline(thrown) ? SOS_LIVE_ONLY_MESSAGE : displayMessage(thrown));
        setReference(errorReference(thrown));
        // Somebody else moved the call: show them what it is now.
        if (thrown instanceof ApiClientError && thrown.code === 'VERSION_CONFLICT') state.reload();
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const confirmResolve = () => {
    setConfirmingResolve(true);
  };

  const confirmEscalate = () => {
    setConfirmingEscalate(true);
  };

  const anyOffered = Object.values(actions).some((gate) => gate.offered);
  // The one reason worth showing when nothing can be done: the claim's, since
  // taking the call is the first thing anyone would try.
  const whyNot = anyOffered ? null : (actions.claim.reason ?? actions.resolve.reason);

  // Only the technician the call was routed to, and only while it is still
  // open and untaken — once claimed, leaving it goes through escalation.
  const mayPassOn =
    actor !== null && sos.assigned_employee_id === actor.id && sos.status === 'open';

  const openPassOn = () => {
    setPassing(true);
    if (colleagues !== null) return;
    setColleaguesError(null);
    // The one list the field surface may read (team_directory); GET
    // /employees is the dispatcher's and excludes the technician.
    getTeamDirectory(api)
      .then((entries) => {
        setColleagues(
          entries.filter(
            (entry) =>
              (entry.role === 'technician' || entry.role === 'senior_technician') &&
              typeof entry.id === 'string' &&
              entry.id !== actor?.id,
          ),
        );
      })
      .catch((thrown: unknown) => {
        setColleaguesError(isOffline(thrown) ? SOS_LIVE_ONLY_MESSAGE : displayMessage(thrown));
      });
  };

  const submitPassOn = () => {
    const target = passTarget?.id;
    if (target === undefined) return;
    setConfirmingPass(false);
    act('הקריאה הועברה.', () =>
      assignSos(api, sos.id, {
        assigned_employee_id: target,
        note: passNote.trim() === '' ? null : passNote.trim(),
      }),
    );
    setPassing(false);
    setPassTarget(null);
    setPassNote('');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{sos.site_name}</Text>
      <Badge label={labelFor(SOS_STATUS_LABELS, sos.status)} />
      {/* Waze first, then the phone's chooser (owner instruction, round 2a item 6, 2026-09-29). */}
      {sos.site_address === undefined || sos.site_address === '' ? null : (
        <>
          <Text style={styles.body}>{sos.site_address}</Text>
          <Button
            label="ניווט"
            tone="secondary"
            onPress={() => {
              void openNavigation(sos.site_address ?? '');
            }}
          />
        </>
      )}

      <Card>
        <Row label="נפתחה" value={formatInstant(sos.requested_at)} />
        {sos.commitment_starts_at !== undefined && sos.commitment_starts_at !== sos.requested_at ? (
          <Row label="תחילת ההתחייבות" value={formatInstant(sos.commitment_starts_at)} />
        ) : null}
        <Row label="יעד הגעה" value={formatInstant(sos.arrival_target_at)} />
        {sos.technician_arrived_at === null && !isSosClosed(sos.status) ? (
          <Row
            label="זמן ליעד"
            value={left >= 0 ? `${String(left)} דקות` : `חלף לפני ${String(-left)} דקות`}
          />
        ) : null}
      </Card>

      {sos.description === null || sos.description === '' ? null : (
        <Card>
          <Text style={styles.body}>{sos.description}</Text>
        </Card>
      )}

      {sos.assigned_employee_id === null && sos.status === 'open' ? (
        <Note>הקריאה נפתחה בסניף ללא טכנאי קבוע ועדיין לא שויכה. המשרד משייך אותה.</Note>
      ) : null}

      {missedArrivalTarget(sos) ? (
        <Note>
          ההגעה חרגה מיעד {String(SOS_ARRIVAL_SLA_HOURS)} השעות. החריגה נרשמה לידיעת ההנהלה בלבד:
          אין פיצוי ללקוח, והחיוב אינו משתנה.
        </Note>
      ) : null}

      {online ? null : <Note>{SOS_LIVE_ONLY_MESSAGE}</Note>}
      {error === null ? null : <ErrorPanel message={error} reference={reference} />}
      {notice === null ? null : <Text style={styles.notice}>{notice}</Text>}

      {actions.claim.offered ? (
        <Button
          label={busy ? 'מעדכן…' : 'לקיחת הקריאה'}
          onPress={() => act('לקחת את הקריאה.', () => claimSos(api, sos.id))}
          disabled={disabled}
        />
      ) : null}

      {actions.en_route.offered ? (
        <Button
          label={busy ? 'מעדכן…' : 'יצאתי לדרך'}
          onPress={() =>
            act('עודכן: בדרך לסניף.', () =>
              updateSosStatus(api, sos.id, { status: 'en_route', expected_version: sos.version }),
            )
          }
          disabled={disabled}
        />
      ) : null}

      {actions.arrived.offered ? (
        <Button
          label={busy ? 'מעדכן…' : 'הגעתי לסניף'}
          onPress={() => act('ההגעה נרשמה.', () => markSosArrived(api, sos.id))}
          disabled={disabled}
        />
      ) : null}

      {/* The treatment stage (finding 4): opens by itself with the arrival,
          in the ticket-closure shape - what was treated, or why it was not
          completed. Closing without it is refused by the server too. */}
      {sos.technician_arrived_at !== null &&
      !isSosClosed(sos.status) &&
      actor !== null &&
      isCurrentSosHandler(sos, actor.id) ? (
        sos.treated_at == null || editingTreatment ? (
          <Card>
            <SectionTitle>טיפול</SectionTitle>
            <ClosedSelect
              label="תוצאת הטיפול"
              options={[
                { value: 'done', label: 'טופל — מה טופל מתועד למטה' },
                { value: 'incomplete', label: 'לא הושלם — עם סיבה' },
              ]}
              value={treatOutcome}
              onChange={(next) => {
                if (next === 'done' || next === 'incomplete') setTreatOutcome(next);
              }}
              disabled={disabled}
            />
            <Field
              label={treatOutcome === 'done' ? 'מה טופל (חובה)' : 'מה כן נעשה (לא חובה)'}
              value={treatNote}
              onChangeText={setTreatNote}
              multiline
              editable={!disabled}
            />
            {treatOutcome === 'incomplete' ? (
              <Field
                label="מדוע הטיפול לא הושלם (חובה)"
                value={treatReason}
                onChangeText={setTreatReason}
                multiline
                editable={!disabled}
              />
            ) : null}
            <Button
              label={busy ? 'שומר…' : 'שמירת הטיפול'}
              onPress={() => {
                const changeId = newClientChangeId();
                act('הטיפול תועד.', () =>
                  recordSosTreatment(
                    api,
                    sos.id,
                    {
                      completed: treatOutcome === 'done',
                      note: treatNote.trim() === '' ? null : treatNote.trim(),
                      incomplete_reason:
                        treatOutcome === 'incomplete' && treatReason.trim() !== ''
                          ? treatReason.trim()
                          : null,
                      client_change_id: changeId,
                    },
                    { idempotencyKey: changeId },
                  ),
                );
                setEditingTreatment(false);
              }}
              disabled={
                disabled ||
                (treatOutcome === 'done' ? treatNote.trim() === '' : treatReason.trim() === '')
              }
            />
          </Card>
        ) : (
          <Card>
            <SectionTitle>טיפול</SectionTitle>
            <Row
              label={sos.treatment_completed === true ? 'טופל' : 'לא הושלם'}
              value={formatInstant(sos.treated_at)}
            />
            {sos.treatment_note == null ? null : (
              <Text style={styles.body}>{sos.treatment_note}</Text>
            )}
            {sos.treatment_incomplete_reason == null ? null : (
              <Text style={styles.body}>{`סיבה: ${sos.treatment_incomplete_reason}`}</Text>
            )}
            <Button
              label="עדכון הטיפול"
              tone="secondary"
              onPress={() => {
                setTreatNote(sos.treatment_note ?? '');
                setTreatOutcome(sos.treatment_completed === true ? 'done' : 'incomplete');
                setTreatReason(sos.treatment_incomplete_reason ?? '');
                setEditingTreatment(true);
              }}
              disabled={disabled}
            />
          </Card>
        )
      ) : null}

      {/* Its own signature, before closing: the call is billed to it (DECISIONS.md §39). */}
      {actions.departed.offered ? (
        <Button
          label={busy ? 'מעדכן…' : 'יצאתי מהסניף'}
          onPress={() => act('היציאה נרשמה.', () => markSosDeparted(api, sos.id))}
          disabled={disabled}
        />
      ) : null}

      {actions.resolve.offered ? (
        <Button
          label={busy ? 'מעדכן…' : 'סגירת הקריאה'}
          onPress={confirmResolve}
          disabled={disabled}
        />
      ) : null}

      {actions.escalate.offered ? (
        <Button
          label="הסלמה לטכנאי בכיר"
          tone="danger"
          onPress={() => setEscalating(true)}
          disabled={disabled}
        />
      ) : null}

      {/* The pass-on (DECISIONS.md section 3): direct word to the colleague, no re-broadcast. */}
      {mayPassOn ? (
        <Button
          label="העברת הקריאה לטכנאי אחר"
          tone="secondary"
          onPress={openPassOn}
          disabled={disabled}
        />
      ) : null}

      {/* The escalation, in its sheet (round 2c part ד.10): what is needed,
          then the explicit confirmation. */}
      <BottomSheet
        visible={escalating}
        title="הסלמה לטכנאי בכיר"
        explanation="הקריאה תעבור לטכנאי בכיר ולהנהלה, עם מה שכתבתם כאן. לא ניתן לקחת אותה בחזרה."
        tone="danger"
        submitLabel="הסלמת הקריאה"
        cancelLabel="חזרה לקריאה"
        busy={busy}
        onSubmit={() => {
          setEscalating(false);
          confirmEscalate();
        }}
        onClose={() => setEscalating(false)}
      >
        <Field
          label="מה נדרש (יועבר לטכנאי הבכיר)"
          value={reason}
          onChangeText={setReason}
          multiline
          editable={!disabled}
          maxLength={2000}
        />
      </BottomSheet>

      {/* The pass-on, in its sheet: a closed choice of colleagues, a word for
          them, then the explicit confirmation. */}
      <BottomSheet
        visible={passing}
        title="העברת הקריאה לטכנאי אחר"
        explanation="הקריאה תישאר פתוחה ויעד ההגעה לא יזוז; הטכנאי שתבחרו יקבל הודעה ישירה, וההתראה לבכירים ולהנהלה לא תישלח שוב."
        submitLabel="העברת הקריאה"
        cancelLabel="חזרה לקריאה"
        busy={busy}
        submitDisabled={disabled || passTarget === null}
        onSubmit={() => {
          setPassing(false);
          setConfirmingPass(true);
        }}
        onClose={() => {
          setPassing(false);
        }}
      >
        {colleaguesError !== null ? (
          <Note>{colleaguesError}</Note>
        ) : colleagues === null ? (
          <Loading />
        ) : colleagues.length === 0 ? (
          <Note>אין כרגע טכנאי פעיל אחר להעביר אליו את הקריאה.</Note>
        ) : (
          <ClosedSelect
            label="למי להעביר"
            value={passTarget?.id ?? null}
            onChange={(next) => {
              setPassTarget(colleagues.find((entry) => entry.id === next) ?? null);
            }}
            options={colleagues
              .filter((entry) => typeof entry.id === 'string')
              .map((entry) => ({ value: entry.id ?? '', label: entry.name }))}
            placeholder="בחירת טכנאי"
            disabled={disabled}
          />
        )}
        <Field
          label="הערה לטכנאי (לא חובה)"
          value={passNote}
          onChangeText={setPassNote}
          multiline
          editable={!disabled}
          maxLength={2000}
        />
      </BottomSheet>

      <ConfirmDialog
        visible={confirmingPass}
        title="העברת הקריאה לטכנאי אחר"
        message={
          passTarget === null ? '' : `הקריאה תועבר אל ${passTarget.name}, עם הודעה ישירה. להעביר?`
        }
        confirmLabel="העברת הקריאה"
        busy={busy}
        onConfirm={submitPassOn}
        onCancel={() => setConfirmingPass(false)}
      />

      <ConfirmDialog
        visible={confirmingResolve}
        title="סגירת קריאת החירום"
        message={resolveConfirmation(sos)}
        confirmLabel="סגירת הקריאה"
        tone="danger"
        busy={busy}
        onConfirm={() => {
          setConfirmingResolve(false);
          act('קריאת החירום נסגרה.', () =>
            updateSosStatus(api, sos.id, { status: 'resolved', expected_version: sos.version }),
          );
        }}
        onCancel={() => setConfirmingResolve(false)}
      />

      <ConfirmDialog
        visible={confirmingEscalate}
        title="הסלמה לטכנאי בכיר"
        message="הקריאה תועבר לטכנאי בכיר ולהנהלה, ולא תוכלו לקחת אותה בחזרה. להסלים?"
        confirmLabel="הסלמת הקריאה"
        tone="danger"
        busy={busy}
        onConfirm={() => {
          setConfirmingEscalate(false);
          act('הקריאה הוסלמה לטכנאי בכיר.', () =>
            escalateSos(api, sos.id, { reason: reason.trim() === '' ? null : reason.trim() }),
          );
        }}
        onCancel={() => setConfirmingEscalate(false)}
      />

      {whyNot === null ? null : <Note>{whyNot}</Note>}

      <SectionTitle>מצב הקריאה</SectionTitle>
      <Card>
        {steps.map((step) => (
          <Row
            key={step.key}
            label={step.label}
            value={step.at === null ? 'טרם' : formatInstant(step.at)}
          />
        ))}
      </Card>

      {isSosClosed(sos.status) ? null : (
        <RaiseOverage
          source={{ kind: 'sos_request', id: sos.id }}
          isOwnWork={
            actor !== null &&
            [
              sos.assigned_employee_id,
              sos.claimed_by_employee_id,
              sos.escalated_to_employee_id,
            ].includes(actor.id)
          }
        />
      )}

      <SurchargesBlock
        kind="sos"
        sourceId={sos.id}
        isOwnWork={
          actor !== null &&
          [
            sos.assigned_employee_id,
            sos.claimed_by_employee_id,
            sos.escalated_to_employee_id,
          ].includes(actor.id)
        }
      />

      <Button label="רענון" tone="secondary" onPress={state.reload} disabled={busy} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  body: { fontSize: T.body, textAlign: 'right', lineHeight: 22 },
  notice: { fontSize: T.help, textAlign: 'right', color: palette.successText },
});
