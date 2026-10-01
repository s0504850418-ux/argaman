import { useState } from 'react';
import { ScrollView, Text } from 'react-native';
import { useRouter } from 'expo-router';

import {
  listCustomerUsers,
  listEmployees,
  requestOwnPasswordReset,
  updateOwnProfile,
} from '@argaman/api-client';
import { isAccountOwner } from '@argaman/client-core';
import { nativeFonts, palette } from '@argaman/design-tokens';
import {
  ActionRow,
  BottomSheet,
  Button,
  Card,
  ClosedSelect,
  ConfirmDialog,
  ErrorPanel,
  Field,
  Note,
  Row,
  SectionTitle,
  useSession,
  useUiProfile,
} from '@argaman/mobile-core';
import { CUSTOMER_USER_ROLE_LABELS, EMPLOYEE_ROLE_LABELS, labelFor } from '@argaman/shared-types';

import { DemoDataSwitch } from '@/components/demo-data-switch';
import { useAction } from '@/lib/staff';
import { useOffline } from '@/lib/offline';

/**
 * "פרופיל", from the side menu's foot (owner instruction, 2026-09-28, item
 * 7; reshaped in the fix run of 2026-10-01, finding 13): who is signed in,
 * editing one's own name and telephone, the password-change link, the
 * demonstration switch for staff, and the two ways out — each explained in
 * one line, so "מכל המכשירים" is understood before it is pressed.
 *
 * The same screen for every role, employee and customer alike: the profile
 * endpoint is own-scope by construction. The sign-in email is NOT edited
 * here — it moves only through the office.
 */
export function ProfileScreen() {
  const { api, actor, reloadActor, signOut, signOutEverywhere } = useSession();
  const offline = useOffline();
  const profile = useUiProfile();

  const employee = actor?.actor_type === 'employee' ? actor : null;
  const customer = actor?.actor_type === 'customer_user' ? actor : null;

  const unsent = offline.summary.pendingChanges + offline.summary.pendingPhotos;

  // The app's own window (round 2b item 5), asking with the act's own name:
  // null when closed, otherwise whether the exit is from every device.
  const [confirming, setConfirming] = useState<{ everywhere: boolean } | null>(null);
  const [displayPicker, setDisplayPicker] = useState(false);
  const [editing, setEditing] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const editAction = useAction();
  const resetAction = useAction();

  const confirm = (everywhere: boolean) => {
    setConfirming({ everywhere });
  };

  const openEdit = () => {
    setFullName(actor?.full_name ?? '');
    setPhone('');
    editAction.clear();
    setEditing(true);
  };

  const saveProfile = () => {
    editAction.run(async () => {
      await updateOwnProfile(api, {
        full_name: fullName.trim() === '' ? null : fullName.trim(),
        ...(phone.trim() === '' ? {} : { phone: phone.trim() }),
      });
      // The header and the drawer read the actor, so the new name shows now.
      reloadActor();
      setEditing(false);
    }, 'הפרופיל נעודכן.');
  };

  const hintStyle = {
    fontSize: profile.text.help,
    fontFamily: nativeFonts.body.regular,
    color: palette.muted,
    textAlign: 'right' as const,
    lineHeight: 18,
  };

  return (
    <ScrollView
      contentContainerStyle={{
        padding: profile.space.screenPadding,
        gap: 12,
        backgroundColor: palette.base,
        flexGrow: 1,
      }}
    >
      <Card>
        <SectionTitle>{actor?.full_name ?? 'לא מזוהה'}</SectionTitle>
        {employee === null ? null : (
          <Row label="תפקיד" value={labelFor(EMPLOYEE_ROLE_LABELS, employee.role)} />
        )}
        {customer === null ? null : (
          <>
            <Row label="תפקיד" value={labelFor(CUSTOMER_USER_ROLE_LABELS, customer.role)} />
            {customer.customer_name == null ? null : (
              <Row label="ארגון" value={customer.customer_name} />
            )}
            {isAccountOwner(actor) ? null : (
              <Note>חיובים, מסלול ואישור תוספות זמן פתוחים לבעל החשבון הראשי בארגון שלכם.</Note>
            )}
          </>
        )}
      </Card>

      <ActionRow
        title="עריכת פרופיל"
        explanation="שם וטלפון · אימייל הכניסה מתחלף רק דרך המשרד"
        onPress={openEdit}
      />
      <ActionRow
        title="שינוי סיסמה"
        explanation="קישור לבחירת סיסמה חדשה נשלח לכתובת הדוא״ל שלך"
        onPress={() => {
          resetAction.clear();
          setResetting(true);
        }}
      />
      {resetAction.done === null ? null : (
        <Text
          style={{
            fontSize: profile.text.body,
            fontFamily: nativeFonts.body.semibold,
            color: palette.successText,
            textAlign: 'right',
          }}
        >
          {resetAction.done}
        </Text>
      )}

      {employee === null ? null : <DemoDataSwitch />}

      {/* Display mode (finding 20): the owner's door into any user's
          interface. Hidden while displaying - the actor is the mask then,
          and the way back is the constant strip under the header. */}
      {employee?.role === 'owner_admin' ? (
        <ActionRow
          title="הצגה כ…"
          explanation="כניסה לממשק של משתמש אחר לבדיקת זרימות · כל פעולה נבדקת מול ההרשאות שלו ונרשמת ביומן על שמך"
          onPress={() => setDisplayPicker(true)}
        />
      ) : null}
      {displayPicker ? <DisplayAsSheet onClose={() => setDisplayPicker(false)} /> : null}

      <Button label="יציאה" tone="secondary" onPress={() => confirm(false)} />
      <Text style={hintStyle}>יציאה — מהמכשיר הזה בלבד.</Text>
      {/* The answer to a lost phone: every session the account holds ends, so
          a device nobody can reach stops working at its next refresh. */}
      <Button label="יציאה מכל המכשירים" tone="danger" onPress={() => confirm(true)} />
      <Text style={hintStyle}>
        יציאה מכל המכשירים — ניתוק החשבון מכל מכשיר אחר שמחובר אליו, למשל אם הטלפון אבד.
      </Text>

      <BottomSheet
        visible={editing}
        title="עריכת פרופיל"
        explanation="שדה ריק נשאר כפי שהוא. השינוי נרשם ביומן הפעולות."
        submitLabel="שמירת הפרופיל"
        cancelLabel="חזרה לפרופיל"
        busy={editAction.busy}
        submitDisabled={fullName.trim() === '' && phone.trim() === ''}
        onSubmit={saveProfile}
        onClose={() => setEditing(false)}
      >
        <Field label="שם מלא" value={fullName} onChangeText={setFullName} />
        <Field
          label="טלפון (ריק = ללא שינוי)"
          value={phone}
          onChangeText={setPhone}
          editable={!editAction.busy}
        />
        <Note>אימייל הכניסה אינו נערך כאן — הוא מתחלף רק דרך המשרד או ההנהלה.</Note>
        {editAction.error === null ? null : (
          <ErrorPanel message={editAction.error} reference={editAction.reference} />
        )}
      </BottomSheet>

      <ConfirmDialog
        visible={resetting}
        title="שינוי סיסמה"
        message="לשלוח קישור לבחירת סיסמה חדשה לכתובת הדוא״ל הרשומה לחשבון?"
        confirmLabel="שליחת הקישור"
        onConfirm={() => {
          setResetting(false);
          resetAction.run(async () => {
            await requestOwnPasswordReset(api);
          }, 'הקישור נשלח לכתובת הדוא״ל שלך.');
        }}
        onCancel={() => {
          setResetting(false);
        }}
      />

      <ConfirmDialog
        visible={confirming !== null}
        title={confirming?.everywhere === true ? 'יציאה מכל המכשירים' : 'יציאה'}
        message={
          unsent > 0
            ? `יש ${String(unsent)} פעולות שממתינות לשליחה. לצאת בכל זאת?`
            : confirming?.everywhere === true
              ? 'ניתוק החשבון מכל מכשיר שמחובר אליו, למשל אם הטלפון אבד. לצאת?'
              : 'יציאה מהמכשיר הזה בלבד. לצאת?'
        }
        confirmLabel={confirming?.everywhere === true ? 'יציאה מכל המכשירים' : 'יציאה'}
        tone="danger"
        onConfirm={() => {
          const everywhere = confirming?.everywhere === true;
          setConfirming(null);
          void (everywhere ? signOutEverywhere() : signOut());
        }}
        onCancel={() => {
          setConfirming(null);
        }}
      />
    </ScrollView>
  );
}

/**
 * The display-mode picker (finding 20): a role, then a person — the server
 * validates, audits and answers with the exact identity, and the surface
 * switches whole. Live-only by the owner's own words: without a network the
 * start simply fails in words, and the offline layer stays off for as long
 * as the mode is on.
 */
const DISPLAY_ROLE_OPTIONS = [
  { value: 'technician', label: 'טכנאי' },
  { value: 'senior_technician', label: 'טכנאי בכיר' },
  { value: 'office_staff', label: 'משרד' },
  { value: 'primary_account_owner', label: 'בעל חשבון ראשי (לקוח)' },
  { value: 'site_employee', label: 'עובד סניף (לקוח)' },
] as const;

function DisplayAsSheet({ onClose }: { onClose: () => void }) {
  const { api, startDisplayAs } = useSession();
  const router = useRouter();
  const action = useAction();
  const [role, setRole] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);
  const [people, setPeople] = useState<{ value: string; label: string }[]>([]);
  const [loadingPeople, setLoadingPeople] = useState(false);

  const customerRole = role === 'primary_account_owner' || role === 'site_employee';

  const chooseRole = (next: string) => {
    setRole(next);
    setUserId(null);
    setPeople([]);
    setLoadingPeople(true);
    const load = async () => {
      if (next === 'primary_account_owner' || next === 'site_employee') {
        const users = await listCustomerUsers(api);
        return users
          .filter((user) => user.role === next && user.status === 'active')
          .map((user) => ({ value: user.id, label: `${user.full_name} · ${user.customer_name}` }));
      }
      const employees = await listEmployees(api, { role: next });
      return employees.map((person) => ({ value: person.id, label: person.full_name }));
    };
    load()
      .then(setPeople)
      .catch(() => {
        setPeople([]);
      })
      .finally(() => {
        setLoadingPeople(false);
      });
  };

  const enter = () => {
    if (userId === null) return;
    action.run(async () => {
      const displayed = await startDisplayAs({
        user_type: customerRole ? 'customer_user' : 'employee',
        user_id: userId,
      });
      onClose();
      router.replace(
        displayed.user_type === 'customer_user'
          ? '/portal'
          : displayed.role === 'technician' || displayed.role === 'senior_technician'
            ? '/field'
            : '/staff',
      );
    });
  };

  return (
    <BottomSheet
      visible
      title="הצגה כ…"
      explanation="הממשק יתחלף במלואו לזה של המשתמש הנבחר. חזרה — בפס העליון, בלחיצה אחת. הפעולות נבדקות מול ההרשאות שלו ונרשמות ביומן על שמך."
      submitLabel="כניסה למצב הצגה"
      cancelLabel="חזרה"
      busy={action.busy}
      submitDisabled={userId === null}
      onSubmit={enter}
      onClose={onClose}
    >
      <ClosedSelect
        label="תפקיד"
        value={role}
        onChange={chooseRole}
        options={DISPLAY_ROLE_OPTIONS.map((option) => ({
          value: option.value,
          label: option.label,
        }))}
      />
      {role === null ? null : (
        <ClosedSelect
          label="משתמש"
          value={userId}
          onChange={setUserId}
          options={people}
          searchable
          placeholder={loadingPeople ? 'טוען…' : 'בחירת משתמש'}
        />
      )}
      {role !== null && !loadingPeople && people.length === 0 ? (
        <Note>אין משתמשים פעילים בתפקיד הזה.</Note>
      ) : null}
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}
