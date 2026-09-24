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
import { FilterRow, FormCard, Heading, OwnerOnly } from '@/components/staff-ui';
import { optional, orDash, useAction } from '@/lib/staff';

/**
 * The staff list, and the role change management alone may make: the web's
 * `/employees`, on the phone (DECISIONS.md section 18).
 *
 * Two absences on this screen are deliberate and both are stated on it. A
 * member of staff cannot be created here, because the row references an auth
 * identity and issuing one is a Supabase Auth admin operation rather than an
 * insert (DECISIONS.md section 8). And nobody may change their own role,
 * status or override flag: each of the three is a check on the person making
 * it, and a check somebody can apply to themselves is not a check. The API
 * refuses it; the screen does not offer it.
 *
 * `listEmployees` answers the whole list with no cursor, so it is read once;
 * the rows stay mounted through a re-read so that a row's own confirmation or
 * refusal is still there after the list refreshes under it.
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
  const [adding, setAdding] = useState(false);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Heading
        title="צוות ארגמן"
        description="הרשימה מציגה עובדים פעילים בלבד. עובד שהושבת נעלם ממנה."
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
          />
        ))
      )}

      <Heading title="גישת-על חריגה — מה זה" />
      <Text style={styles.hint}>
        מתג אבטחה לבעל העסק בלבד, כבוי כברירת מחדל. הוא נועד למערכת שמשרתת כמה עסקים נפרדים, כדי
        שמנהל יוכל לחצות בין הנתונים שלהם. בארגמן יש עסק אחד, ולכן הדלקתו אינה פותחת שום מסך או נתון
        נוסף — כל העובדים כבר רואים את כל הלקוחות לפי התפקיד שלהם. כל הדלקה וכל כיבוי נרשמים ביומן
        הפעולות. אין סיבה להדליק אותו.
      </Text>
    </ScrollView>
  );
}

/** One member of staff: who they are, the change management may make, and the reset link. */
function EmployeeCard({
  employee,
  isSelf,
  onSaved,
}: {
  employee: EmployeeSummary;
  isSelf: boolean;
  onSaved: () => void;
}) {
  const { api } = useSession();
  const update = useAction();
  const reset = useAction();
  const [role, setRole] = useState(employee.role);
  const [status, setStatus] = useState<'active' | 'disabled'>('active');
  const [override, setOverride] = useState(false);

  // The flag is only offered on a row that already holds the management role;
  // the API refuses it for anybody else, and so does the screen.
  const holdsManagement = employee.role === 'owner_admin';
  const chosenRole = isRole(role) ? role : null;

  const save = () => {
    if (chosenRole === null) return;
    update.run(async () => {
      await updateEmployee(api, employee.id, {
        role: chosenRole,
        status,
        tenant_boundary_override_enabled: holdsManagement ? override : null,
      });
      onSaved();
    }, 'העדכון נשמר.');
  };

  const sendReset = () => {
    reset.run(async () => {
      await sendEmployeePasswordReset(api, employee.id);
    }, 'העדכון נשמר.');
  };

  const details = (
    <>
      <Row label="תפקיד" value={labelFor(EMPLOYEE_ROLE_LABELS, employee.role)} />
      <Row label="טלפון" value={<PhoneLink phone={employee.phone} />} />
      <Row label="אזור" value={orDash(employee.territory)} />
    </>
  );

  return (
    <>
      {isSelf ? (
        <Card>
          <Text style={styles.title}>{employee.full_name}</Text>
          {details}
          <Note>לא ניתן לשנות את עצמך</Note>
        </Card>
      ) : (
        <FormCard
          title={employee.full_name}
          action={update}
          submitLabel="שמירה"
          onSubmit={save}
          disabled={chosenRole === null}
        >
          {details}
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
          <Text style={styles.fieldLabel}>מצב</Text>
          <FilterRow>
            <Chip
              label="פעיל"
              active={status === 'active'}
              disabled={update.busy}
              onPress={() => setStatus('active')}
            />
            <Chip
              label="מושבת"
              active={status === 'disabled'}
              disabled={update.busy}
              onPress={() => setStatus('disabled')}
            />
          </FilterRow>
          {holdsManagement ? (
            <FilterRow>
              <Chip
                role="button"
                label="גישת-על חריגה"
                active={override}
                disabled={update.busy}
                onPress={() => setOverride(!override)}
              />
            </FilterRow>
          ) : null}
        </FormCard>
      )}

      <FormCard
        title="גישה"
        action={reset}
        submitLabel="שליחת קישור לאיפוס"
        onSubmit={sendReset}
        tone="secondary"
      />
    </>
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
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  fieldLabel: { fontSize: 14, textAlign: 'right', opacity: 0.7 },
});
