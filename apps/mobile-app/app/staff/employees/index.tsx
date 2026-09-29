import { useCallback, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  inviteEmployee,
  listEmployees,
  resetEmployeeInitialPassword,
  sendEmployeePasswordReset,
  updateEmployee,
} from '@argaman/api-client';
import type { EmployeeSummary } from '@argaman/api-client';
import {
  ActionRow,
  BottomSheet,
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

import { fieldProfile, nativeFonts, palette, radii } from '@argaman/design-tokens';

const T = fieldProfile.text;

/** The username domain DECISIONS.md §8 fixes: an identifier, not a mailbox. */
const USERNAME_DOMAIN = 'argaman-business.co.il';

/** The typed first name, as the username local part — or null when it cannot be one. */
function usernameLocalPart(typed: string): string | null {
  const latin = typed.trim().toLowerCase();
  return /^[a-z][a-z0-9.-]{0,63}$/.test(latin) ? latin : null;
}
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
            בהזמנה במייל העובד בוחר סיסמה בעצמו. בסיסמה ראשונית המערכת מייצרת סיסמה, מציגה אותה פעם
            אחת בלבד ואינה שומרת אותה — והעובד מחליף אותה בכניסה הראשונה.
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
 * The one-time display of a server-generated initial password
 * (DECISIONS.md §8): the app's own window — never Alert.alert — with the
 * credential selectable and the warning that it will not be shown again.
 * Both buttons close it, because there is nothing else to do with it; a
 * password lost anyway is recovered with another "איפוס עם סיסמה ראשונית".
 */
function IssuedPasswordDialog({
  issued,
  onClose,
}: {
  issued: { title: string; username: string | null; password: string } | null;
  onClose: () => void;
}) {
  return (
    <ConfirmDialog
      visible={issued !== null}
      title={issued?.title ?? 'סיסמה ראשונית'}
      message="הסיסמה מוצגת פעם אחת בלבד — לא יוצג שוב. העבירו אותה לעובד עכשיו; בכניסה הראשונה המערכת תחייב אותו לבחור סיסמה חדשה."
      confirmLabel="העברתי את הסיסמה לעובד"
      cancelLabel="סגירה"
      onConfirm={onClose}
      onCancel={onClose}
    >
      {issued === null ? null : (
        <>
          {issued.username === null ? null : (
            <>
              <Text style={styles.credentialLabel}>שם משתמש</Text>
              <Text style={styles.credential} selectable>
                {issued.username}
              </Text>
            </>
          )}
          <Text style={styles.credentialLabel}>סיסמה ראשונית</Text>
          <Text style={styles.credential} selectable>
            {issued.password}
          </Text>
        </>
      )}
    </ConfirmDialog>
  );
}

/**
 * One member of staff, in the entity-screen template (round 2b item 10א):
 * the card is the facts, and every change is a row beneath it opening one
 * sheet — the details, the reset link, the owner-only initial password
 * (DECISIONS.md §8), and, last and red, "השבתת עובד". The one-time password
 * display stays a dialog: a secret shown once is not an action form.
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
  const initialReset = useAction();
  const [sheet, setSheet] = useState<'edit' | 'reset' | 'disable' | null>(null);
  const [fullName, setFullName] = useState(employee.full_name);
  const [phone, setPhone] = useState(employee.phone ?? '');
  const [territory, setTerritory] = useState(employee.territory ?? '');
  const [role, setRole] = useState(employee.role);
  const [resetConfirming, setResetConfirming] = useState(false);
  const [issuedPassword, setIssuedPassword] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const chosenRole = isRole(role) ? role : null;

  const openSheet = (which: 'edit' | 'reset' | 'disable') => {
    update.clear();
    reset.clear();
    disable.clear();
    setSheet(which);
  };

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
      setSheet(null);
      onSaved();
    }, 'העדכון נשמר.');
  };

  const confirmDisable = () => {
    disable.run(async () => {
      const updated = await updateEmployee(api, employee.id, {
        status: 'disabled',
        status_reason: reason.trim(),
      });
      setSheet(null);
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
      setSheet(null);
    }, 'קישור האיפוס נשלח.');
  };

  const confirmInitialReset = () => {
    initialReset.run(async () => {
      const result = await resetEmployeeInitialPassword(api, employee.id);
      setResetConfirming(false);
      // Answered exactly once; held only in this component's state until the
      // owner closes the window, and stored nowhere (DECISIONS.md §8).
      setIssuedPassword(result.initial_password ?? null);
      return 'נוצרה סיסמה ראשונית.';
    });
  };

  return (
    <>
      <Card>
        <Text style={styles.title}>{employee.full_name}</Text>
        <EmployeeDetails employee={employee} />
        {update.done === null ? null : <Text style={styles.done}>{update.done}</Text>}
        {reset.done === null ? null : <Text style={styles.done}>{reset.done}</Text>}
        {initialReset.done === null ? null : <Text style={styles.done}>{initialReset.done}</Text>}
      </Card>

      <ActionRow
        title="עריכת הפרטים"
        explanation="שם, טלפון, תפקיד ואזור · שם ריק נשאר כפי שהוא"
        onPress={() => openSheet('edit')}
      />
      <ActionRow
        title="שליחת קישור לאיפוס"
        explanation="העובד מקבל קישור לבחירת סיסמה חדשה"
        onPress={() => openSheet('reset')}
      />
      <ActionRow
        title="איפוס עם סיסמה ראשונית"
        explanation="המערכת מייצרת סיסמה ומציגה אותה פעם אחת בלבד"
        onPress={() => {
          initialReset.clear();
          setResetConfirming(true);
        }}
      />
      {isSelf ? (
        <Note>את התפקיד והמצב של עצמך אי אפשר לשנות; את הפרטים — כן.</Note>
      ) : (
        <ActionRow
          title="השבתת עובד"
          explanation="סיבה חובה · דבר אינו נמחק, ואפשר להפעיל מחדש"
          danger
          onPress={() => {
            setReason('');
            openSheet('disable');
          }}
        />
      )}

      <BottomSheet
        visible={sheet === 'edit'}
        title={`עריכת ${employee.full_name}`}
        explanation="שם ריק נשאר כפי שהוא. טלפון ריק ו״ללא אזור״ מרוקנים את השדה."
        submitLabel="שמירת הפרטים"
        cancelLabel="חזרה לצוות"
        busy={update.busy}
        onSubmit={save}
        onClose={() => setSheet(null)}
      >
        <Field label="שם מלא" value={fullName} onChangeText={setFullName} editable={!update.busy} />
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
        {update.error === null ? null : (
          <ErrorPanel message={update.error} reference={update.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'reset'}
        title={`שליחת קישור לאיפוס — ${employee.full_name}`}
        explanation="העובד יקבל קישור לבחירת סיסמה חדשה; הסיסמה הנוכחית ממשיכה לעבוד עד שיחליף."
        submitLabel="שליחת הקישור"
        cancelLabel="חזרה לצוות"
        busy={reset.busy}
        onSubmit={sendReset}
        onClose={() => setSheet(null)}
      >
        {reset.error === null ? null : (
          <ErrorPanel message={reset.error} reference={reset.reference} />
        )}
      </BottomSheet>

      <BottomSheet
        visible={sheet === 'disable'}
        title={`השבתת ${employee.full_name}`}
        explanation="העובד ינותק מכל המכשירים, וביקורים עתידיים שלו יחזרו לממתין לשיבוץ; דבר אינו נמחק, ואפשר להפעיל מחדש."
        tone="danger"
        submitLabel="השבתת העובד"
        cancelLabel="חזרה לצוות"
        busy={disable.busy}
        submitDisabled={reason.trim() === ''}
        onSubmit={confirmDisable}
        onClose={() => setSheet(null)}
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
      </BottomSheet>

      <ConfirmDialog
        visible={resetConfirming}
        title={`איפוס עם סיסמה ראשונית — ${employee.full_name}`}
        message="המערכת תייצר סיסמה ראשונית ותציג אותה פעם אחת. הסיסמה הנוכחית של העובד תפסיק לעבוד מיד, ובכניסה הבאה הוא יחויב לבחור סיסמה חדשה."
        confirmLabel="איפוס והצגת הסיסמה"
        tone="danger"
        busy={initialReset.busy}
        onConfirm={confirmInitialReset}
        onCancel={() => setResetConfirming(false)}
      >
        {initialReset.error === null ? null : (
          <ErrorPanel message={initialReset.error} reference={initialReset.reference} />
        )}
      </ConfirmDialog>

      <IssuedPasswordDialog
        issued={
          issuedPassword === null
            ? null
            : {
                title: `סיסמה ראשונית — ${employee.full_name}`,
                username: null,
                password: issuedPassword,
              }
        }
        onClose={() => setIssuedPassword(null)}
      />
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
 * Bringing somebody onto the staff, one of two ways (DECISIONS.md §8).
 *
 * "הזמנה במייל": no password is chosen here and none is shown — the identity
 * service sends an invitation to the address given, and the person sets
 * their own secret at the other end.
 *
 * "סיסמה ראשונית": for an employee with no mailbox. The username is built
 * from the English first name as `<name>@argaman-business.co.il` — an
 * identifier, no mail is sent — and the server generates the password and
 * answers it exactly once. The card stays mounted, form and all, until the
 * owner has closed the one-time display; only then does the list take over.
 */
function InviteCard({ onInvited }: { onInvited: () => void }) {
  const { api } = useSession();
  const action = useAction();
  const [mode, setMode] = useState<'invite' | 'password'>('invite');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [latinName, setLatinName] = useState('');
  const [role, setRole] = useState<EmployeeRole>(EMPLOYEE_ROLES[0]);
  const [phone, setPhone] = useState('');
  const [territory, setTerritory] = useState('');
  const [issued, setIssued] = useState<{ username: string; password: string } | null>(null);

  const localPart = usernameLocalPart(latinName);
  const username = localPart === null ? null : `${localPart}@${USERNAME_DOMAIN}`;
  const canSubmit =
    fullName.trim() !== '' && (mode === 'invite' ? email.trim() !== '' : username !== null);

  const resetForm = () => {
    setFullName('');
    setEmail('');
    setLatinName('');
    setRole(EMPLOYEE_ROLES[0]);
    setPhone('');
    setTerritory('');
  };

  const submit = () => {
    const address = mode === 'password' ? username : email.trim();
    if (address === null || address === '') return;
    action.run(async () => {
      const result = await inviteEmployee(api, {
        email: address,
        full_name: fullName.trim(),
        role,
        phone: optional(phone),
        territory: optional(territory),
        ...(mode === 'password' ? { initial_password: true as const } : {}),
      });
      if (mode === 'password' && result.initial_password !== undefined) {
        // Held only here until the window closes; nothing stores it.
        setIssued({ username: address, password: result.initial_password });
        return 'העובד נוסף.';
      }
      resetForm();
      onInvited();
      return 'העדכון נשמר.';
    });
  };

  return (
    <>
      <FormCard
        title="הוספת עובד חדש"
        action={action}
        submitLabel={mode === 'password' ? 'הוספה והצגת הסיסמה' : 'שליחת הזמנה'}
        onSubmit={submit}
        disabled={!canSubmit}
      >
        <Field label="שם מלא" value={fullName} onChangeText={setFullName} editable={!action.busy} />
        <Text style={styles.fieldLabel}>דרך ההצטרפות</Text>
        <FilterRow>
          <Chip
            label="הזמנה במייל"
            active={mode === 'invite'}
            disabled={action.busy}
            onPress={() => setMode('invite')}
          />
          <Chip
            label="סיסמה ראשונית"
            active={mode === 'password'}
            disabled={action.busy}
            onPress={() => setMode('password')}
          />
        </FilterRow>
        {mode === 'invite' ? (
          <Field
            label="דוא״ל"
            value={email}
            onChangeText={setEmail}
            keyboardType="email-address"
            editable={!action.busy}
          />
        ) : (
          <>
            <Field
              label="שם פרטי באנגלית"
              value={latinName}
              onChangeText={setLatinName}
              editable={!action.busy}
            />
            <Text style={styles.hint}>
              {username === null
                ? `שם המשתמש ייבנה מהשם באנגלית: <השם>@${USERNAME_DOMAIN} — מזהה לכניסה בלבד, לא נשלח אליו דואר.`
                : `שם המשתמש שייווצר: ${username} — מזהה לכניסה בלבד, לא נשלח אליו דואר.`}
            </Text>
          </>
        )}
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

      <IssuedPasswordDialog
        issued={
          issued === null
            ? null
            : {
                title: `סיסמה ראשונית — ${fullName.trim()}`,
                username: issued.username,
                password: issued.password,
              }
        }
        onClose={() => {
          setIssued(null);
          resetForm();
          onInvited();
        }}
      />
    </>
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
  credentialLabel: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
  credential: {
    fontSize: T.cardTitle,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'center',
    writingDirection: 'ltr',
    backgroundColor: palette.base,
    borderRadius: radii.md,
    paddingVertical: 8,
    paddingHorizontal: 12,
    letterSpacing: 1,
  },
});
