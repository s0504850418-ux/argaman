import { useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { inviteEmployee } from '@argaman/api-client';
import { Button, Card, ClosedSelect, ErrorPanel, Field, useSession } from '@argaman/mobile-core';
import { EMPLOYEE_ROLES, EMPLOYEE_ROLE_LABELS } from '@argaman/shared-types';
import type { EmployeeRole } from '@argaman/shared-types';

import { IssuedPasswordDialog } from '@/components/issued-password-dialog';
import { OwnerOnly } from '@/components/staff-ui';
import { optional, useAction } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;

/** The username domain DECISIONS.md §8 fixes: an identifier, not a mailbox. */
const USERNAME_DOMAIN = 'argaman-business.co.il';

/** The typed first name, as the username local part — or null when it cannot be one. */
function usernameLocalPart(typed: string): string | null {
  const latin = typed.trim().toLowerCase();
  return /^[a-z][a-z0-9.-]{0,63}$/.test(latin) ? latin : null;
}

/**
 * Bringing somebody onto the staff, one of two ways (DECISIONS.md §8) — its
 * own screen since round 2c item 7, with the same fields and the same
 * logic the staff list's form had.
 *
 * "הזמנה במייל": no password is chosen here and none is shown — the identity
 * service sends an invitation to the address given, and the person sets
 * their own secret at the other end.
 *
 * "סיסמה ראשונית": for an employee with no mailbox. The username is built
 * from the English first name as `<name>@argaman-business.co.il` — an
 * identifier, no mail is sent — and the server generates the password and
 * answers it exactly once. The screen stays, form and all, until the owner
 * has closed the one-time display; only then does the list take over.
 */
export default function NewEmployeeScreen() {
  return (
    <OwnerOnly>
      <InviteForm />
    </OwnerOnly>
  );
}

function InviteForm() {
  const { api } = useSession();
  const router = useRouter();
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
      router.replace('/staff/employees');
      return 'העדכון נשמר.';
    });
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        בהזמנה במייל העובד בוחר סיסמה בעצמו. בסיסמה ראשונית המערכת מייצרת סיסמה, מציגה אותה פעם אחת
        בלבד ואינה שומרת אותה — והעובד מחליף אותה בכניסה הראשונה.
      </Text>
      <Card>
        <Text style={styles.cardTitle}>הוספת עובד חדש</Text>
        <Field label="שם מלא" value={fullName} onChangeText={setFullName} editable={!action.busy} />
        <ClosedSelect
          label="דרך ההצטרפות"
          value={mode}
          onChange={(next) => {
            if (next === 'invite' || next === 'password') setMode(next);
          }}
          disabled={action.busy}
          options={[
            { value: 'invite', label: 'הזמנה במייל' },
            { value: 'password', label: 'סיסמה ראשונית' },
          ]}
        />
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
        <ClosedSelect
          label="תפקיד"
          value={role}
          onChange={(next) => {
            const found = EMPLOYEE_ROLES.find((it) => it === next);
            if (found !== undefined) setRole(found);
          }}
          disabled={action.busy}
          options={EMPLOYEE_ROLES.map((value) => ({
            value,
            label: EMPLOYEE_ROLE_LABELS[value],
          }))}
        />
        <Field label="טלפון" value={phone} onChangeText={setPhone} editable={!action.busy} />
        <Field label="אזור" value={territory} onChangeText={setTerritory} editable={!action.busy} />
        {action.error === null ? null : (
          <ErrorPanel message={action.error} reference={action.reference} />
        )}
        {action.done === null ? null : <Text style={styles.done}>{action.done}</Text>}
        <Button
          label={action.busy ? 'שולח…' : mode === 'password' ? 'הוספה והצגת הסיסמה' : 'שליחת הזמנה'}
          onPress={submit}
          disabled={!canSubmit || action.busy}
        />
      </Card>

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
          router.replace('/staff/employees');
        }}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  cardTitle: {
    fontSize: T.cardTitle,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'right',
  },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
