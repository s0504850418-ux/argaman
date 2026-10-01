import { useState } from 'react';
import { ScrollView, Text } from 'react-native';

import { requestOwnPasswordReset, updateOwnProfile } from '@argaman/api-client';
import { isAccountOwner } from '@argaman/client-core';
import { nativeFonts, palette } from '@argaman/design-tokens';
import {
  ActionRow,
  BottomSheet,
  Button,
  Card,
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
