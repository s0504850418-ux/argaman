import { useCallback, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  inviteEmployee,
  listEmployees,
  sendEmployeePasswordReset,
  updateEmployee,
} from '@argaman/api-client';
import type { EmployeeSummary } from '@argaman/api-client';
import {
  Button,
  Card,
  Chip,
  ConfirmDialog,
  Empty,
  ErrorPanel,
  Field,
  Loading,
  Note,
  Row,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { EMPLOYEE_ROLES, EMPLOYEE_ROLE_LABELS, labelFor } from '@argaman/shared-types';
import type { EmployeeRole } from '@argaman/shared-types';

import { PhoneLink } from '@/components/phone-link';
import { ServiceAreaPicker } from '@/components/service-area-picker';
import { FilterRow, FormCard, Heading, OwnerOnly } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The staff list, and the changes management alone may make: the web's
 * `/employees`, on the phone (DECISIONS.md section 18).
 *
 * Each employee has "עריכה" — name, telephone, role and service area — and
 * "השבתת עובד", which asks for a reason in the app's own confirmation window
 * (owner instruction, round 2a item 4, 2026-09-29). A disabled employee is
 * never deleted: they move to "מושבתים" under the list, with "הפעלה מחדש".
 *
 * Two absences on this screen are deliberate and both are stated on it. A
 * member of staff cannot be created here, because the row references an auth
 * identity and issuing one is a Supabase Auth admin operation rather than an
 * insert (DECISIONS.md section 8). And nobody may change their own role or
 * status: each is a check on the person making it, and a check somebody can
 * apply to themselves is not a check. The API refuses it; the screen does not
 * offer it. One's own name, telephone and service area may be corrected.
 *
 * `listEmployees` answers the whole list with no cursor, so each list is read
 * once; the rows stay mounted through a re-read so that a row's own
 * confirmation or refusal is still there after the list refreshes under it.
 * A disablement or a re-enable moves the row to the other list, so its
 * confirmation is shown above both.
 */
export default function StaffEmployeesScreen() {
  return (
    <OwnerOnly>
      <EmployeesList />
    </OwnerOnly>
  );
}

function isRole(value: string | undefined): value is EmployeeRole {
  return value !== undefined && (EMPLOYEE_ROLES as readonly string[]).includes(value);
}

function EmployeesList() {
  const { api, actor } = useSession();
  const params = useLocalSearchParams<{ role?: string }>();
  const [role, setRole] = useState<EmployeeRole | null>(isRole(params.role) ? params.role : null);

  const load = useCallback(() => listEmployees(api, { role: role ?? undefined }), [api, role]);
  const state = useAsync(load, [api, role]);
  const loadDisabled = useCallback(
    () => listEmployees(api, { role: role ?? undefined, status: 'disabled' }),
    [api, role],
  );
  const disabled = useAsync(loadDisabled, [api, role]);
  const [adding, setAdding] = useState(false);
  // The confirmation of a disablement or a re-enable, whose row has moved.
  const [notice, setNotice] = useState<string | null>(null);

  const reloadBoth = (message?: string) => {
    setNotice(message ?? null);
    state.reload();
    disabled.reload();
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Heading
        title="צוות ארגמן"
        description="העובדים הפעילים, ומתחתם העובדים שהושבתו. עובד מושבת אינו נמחק ואפשר להפעיל אותו מחדש."
      />

      {/* The invitation opens from the top of the list (owner instruction 7ה). */}
      <Button
        label={adding ? 'ביטול הוספת עובד' : 'הוספת עובד'}
        tone={adding ? 'secondary' : 'primary'}
        onPress={() => setAdding((value) => !value)}
      />
      {adding ? (
        <>
          <Text style={styles.hint}>
            ההזמנה נשלחת בדוא״ל, והעובד בוחר סיסמה בעצמו. המערכת אינה מייצרת סיסמה, אינה מציגה אחת
            ואינה שומרת אחת.
          </Text>
          <InviteCard
            onInvited={() => {
              setAdding(false);
              state.reload();
            }}
          />
        </>
      ) : null}

      {notice === null ? null : <Text style={styles.done}>{notice}</Text>}

      <FilterRow>
        <Chip label="הכול" active={role === null} onPress={() => setRole(null)} />
        {EMPLOYEE_ROLES.map((value) => (
          <Chip
            key={value}
            label={EMPLOYEE_ROLE_LABELS[value]}
            active={role === value}
            onPress={() => setRole(value)}
          />
        ))}
      </FilterRow>

      {state.data === null ? (
        state.loading ? (
          <Loading />
        ) : (
          <ErrorPanel
            message={state.error ?? 'הצוות לא נטען.'}
            reference={state.errorReference}
            onRetry={state.reload}
          />
        )
      ) : state.data.length === 0 ? (
        <Empty label="אין עובדים פעילים בתפקיד הזה." />
      ) : (
        state.data.map((employee) => (
          <EmployeeCard
            key={employee.id}
            employee={employee}
            isSelf={employee.id === actor?.id}
            onSaved={state.reload}
            onDisabled={reloadBoth}
          />
        ))
      )}

      <Heading
        title="מושבתים"
        description="עובדים שהושבתו: אינם יכולים להתחבר ואינם משובצים לביקורים. דבר מהם לא נמחק."
      />
      {disabled.data === null ? (
        disabled.loading ? (
          <Loading />
        ) : (
          <ErrorPanel
            message={disabled.error ?? 'רשימת המושבתים לא נטענה.'}
            reference={disabled.errorReference}
            onRetry={disabled.reload}
          />
        )
      ) : disabled.data.length === 0 ? (
        <Empty label="אין עובדים מושבתים." />
      ) : (
        disabled.data.map((employee) => (
          <DisabledCard key={employee.id} employee={employee} onEnabled={reloadBoth} />
        ))
      )}
    </ScrollView>
  );
}

function EmployeeDetails({ employee }: { employee: EmployeeSummary }) {
  return (
    <>
      <Row label="תפקיד" value={labelFor(EMPLOYEE_ROLE_LABELS, employee.role)} />
      <Row label="טלפון" value={<PhoneLink phone={employee.phone} />} />
      <Row label="אזור שירות" value={orDash(employee.territory)} />
    </>
  );
}

/**
 * One member of staff: who they are, "עריכה", "השבתת עובד" and the reset
 * link.
 */
function EmployeeCard({
  employee,
  isSelf,
  onSaved,
  onDisabled,
}: {
  employee: EmployeeSummary;
  isSelf: boolean;
  onSaved: () => void;
  onDisabled: (message: string) => void;
}) {
  const { api } = useSession();
  const update = useAction();
  const disable = useAction();
  const reset = useAction();
  const [editing, setEditing] = useState(false);
  const [fullName, setFullName] = useState(employee.full_name);
  const [phone, setPhone] = useState(employee.phone ?? '');
  const [territory, setTerritory] = useState(employee.territory ?? '');
  const [role, setRole] = useState(employee.role);
  const [confirming, setConfirming] = useState(false);
  const [reason, setReason] = useState('');
  const chosenRole = isRole(role) ? role : null;

  const save = () => {
    update.run(async () => {
      await updateEmployee(api, employee.id, {
        // An empty name stays as it was; an empty telephone or "ללא אזור" clears.
        full_name: optional(fullName),
        phone: optional(phone),
        territory: optional(territory),
        // Not offered on one's own record: the API refuses it there.
        ...(isSelf || chosenRole === null ? {} : { role: chosenRole }),
      });
      setEditing(false);
      onSaved();
    }, 'העדכון נשמר.');
  };

  const confirmDisable = () => {
    disable.run(async () => {
      const updated = await updateEmployee(api, employee.id, {
        status: 'disabled',
        status_reason: reason.trim(),
      });
      setConfirming(false);
      const count = updated.visits_unassigned ?? 0;
      onDisabled(
        count > 0
          ? `${employee.full_name} הושבת. ${String(count)} ביקורים עתידיים שלו חזרו לממתין לשיבוץ.`
          : `${employee.full_name} הושבת.`,
      );
    });
  };

  const sendReset = () => {
    reset.run(async () => {
      await sendEmployeePasswordReset(api, employee.id);
    }, 'העדכון נשמר.');
  };

  return (
    <>
      <Card>
        <Text style={styles.title}>{employee.full_name}</Text>
        <EmployeeDetails employee={employee} />
        {update.done === null ? null : <Text style={styles.done}>{update.done}</Text>}
        <Button
          label={editing ? 'סגירת העריכה' : 'עריכה'}
          tone="secondary"
          onPress={() => setEditing((value) => !value)}
        />
        {isSelf ? (
          <Note>את התפקיד והמצב של עצמך אי אפשר לשנות; את הפרטים — כן.</Note>
        ) : (
          <Button
            label="השבתת עובד"
            tone="danger"
            onPress={() => {
              disable.clear();
              setReason('');
              setConfirming(true);
            }}
          />
        )}
      </Card>

      {editing ? (
        <FormCard
          title={`עריכת ${employee.full_name}`}
          description="שם ריק נשאר כפי שהוא. טלפון ריק ו״ללא אזור״ מרוקנים את השדה."
          action={update}
          submitLabel="שמירה"
          onSubmit={save}
        >
          <Field
            label="שם מלא"
            value={fullName}
            onChangeText={setFullName}
            editable={!update.busy}
          />
          <Field label="טלפון" value={phone} onChangeText={setPhone} editable={!update.busy} />
          {isSelf ? null : (
            <>
              <Text style={styles.fieldLabel}>תפקיד</Text>
              <FilterRow>
                {EMPLOYEE_ROLES.map((value) => (
                  <Chip
                    key={value}
                    label={EMPLOYEE_ROLE_LABELS[value]}
                    active={role === value}
                    disabled={update.busy}
                    onPress={() => setRole(value)}
                  />
                ))}
              </FilterRow>
            </>
          )}
          <ServiceAreaPicker value={territory} onChange={setTerritory} disabled={update.busy} />
        </FormCard>
      ) : null}

      <FormCard
        title="גישה"
        action={reset}
        submitLabel="שליחת קישור לאיפוס"
        onSubmit={sendReset}
        tone="secondary"
      />

      <ConfirmDialog
        visible={confirming}
        title={`השבתת ${employee.full_name}`}
        message="העובד ינותק מכל המכשירים ומכל החיבורים, והביקורים העתידיים ששובץ אליהם יחזרו ל״ממתין לשיבוץ״. דבר אינו נמחק, ואפשר להפעיל אותו מחדש."
        confirmLabel="השבתה"
        tone="danger"
        busy={disable.busy}
        confirmDisabled={reason.trim() === ''}
        onConfirm={confirmDisable}
        onCancel={() => setConfirming(false)}
      >
        <Field
          label="סיבת ההשבתה"
          value={reason}
          onChangeText={setReason}
          multiline
          editable={!disable.busy}
        />
        {disable.error === null ? null : (
          <ErrorPanel message={disable.error} reference={disable.reference} />
        )}
      </ConfirmDialog>
    </>
  );
}

/** A disabled employee, under "מושבתים", with "הפעלה מחדש". */
function DisabledCard({
  employee,
  onEnabled,
}: {
  employee: EmployeeSummary;
  onEnabled: (message: string) => void;
}) {
  const { api } = useSession();
  const enable = useAction();
  const [confirming, setConfirming] = useState(false);

  const confirmEnable = () => {
    enable.run(async () => {
      const updated = await updateEmployee(api, employee.id, { status: 'active' });
      setConfirming(false);
      const count = updated.visits_assigned ?? 0;
      onEnabled(
        count > 0
          ? `${employee.full_name} הופעל מחדש. ${String(count)} ביקורים בסניפים שהוא הטכנאי הקבוע שלהם חזרו אליו.`
          : `${employee.full_name} הופעל מחדש.`,
      );
    });
  };

  return (
    <Card>
      <Text style={styles.title}>{employee.full_name}</Text>
      <EmployeeDetails employee={employee} />
      <Button
        label="הפעלה מחדש"
        onPress={() => {
          enable.clear();
          setConfirming(true);
        }}
      />
      <ConfirmDialog
        visible={confirming}
        title={`הפעלה מחדש של ${employee.full_name}`}
        message="העובד יוכל להתחבר שוב. ביקורים עתידיים שאיש לא שובץ אליהם, בסניפים שהוא הטכנאי הקבוע שלהם, יחזרו אליו."
        confirmLabel="הפעלה מחדש"
        busy={enable.busy}
        onConfirm={confirmEnable}
        onCancel={() => setConfirming(false)}
      >
        {enable.error === null ? null : (
          <ErrorPanel message={enable.error} reference={enable.reference} />
        )}
      </ConfirmDialog>
    </Card>
  );
}

/**
 * Bringing somebody onto the staff.
 *
 * No password is chosen here and none is shown: the identity service sends an
 * invitation to the address given, and the person sets their own secret at the
 * other end. This screen never holds a credential, which is the only
 * arrangement in which it cannot leak one.
 */
function InviteCard({ onInvited }: { onInvited: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<EmployeeRole>(EMPLOYEE_ROLES[0]);
  const [phone, setPhone] = useState('');
  const [territory, setTerritory] = useState('');

  const canSubmit = fullName.trim() !== '' && email.trim() !== '';

  const submit = () => {
    action.run(async () => {
      await inviteEmployee(api, {
        email: email.trim(),
        full_name: fullName.trim(),
        role,
        phone: optional(phone),
        territory: optional(territory),
      });
      setFullName('');
      setEmail('');
      setRole(EMPLOYEE_ROLES[0]);
      setPhone('');
      setTerritory('');
      onInvited();
    }, 'העדכון נשמר.');
  };

  return (
    <FormCard
      title="הזמנת עובד חדש"
      action={action}
      submitLabel="שליחת הזמנה"
      onSubmit={submit}
      disabled={!canSubmit}
    >
      <Field label="שם מלא" value={fullName} onChangeText={setFullName} editable={!action.busy} />
      <Field
        label="דוא״ל"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        editable={!action.busy}
      />
      <Text style={styles.fieldLabel}>תפקיד</Text>
      <FilterRow>
        {EMPLOYEE_ROLES.map((value) => (
          <Chip
            key={value}
            label={EMPLOYEE_ROLE_LABELS[value]}
            active={role === value}
            disabled={action.busy}
            onPress={() => setRole(value)}
          />
        ))}
      </FilterRow>
      <Field label="טלפון" value={phone} onChangeText={setPhone} editable={!action.busy} />
      <Field label="אזור" value={territory} onChangeText={setTerritory} editable={!action.busy} />
    </FormCard>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  fieldLabel: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
