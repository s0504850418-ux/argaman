import { Alert, ScrollView } from 'react-native';

import { isAccountOwner } from '@argaman/client-core';
import { palette } from '@argaman/design-tokens';
import {
  Button,
  Card,
  Note,
  Row,
  SectionTitle,
  useSession,
  useUiProfile,
} from '@argaman/mobile-core';
import { CUSTOMER_USER_ROLE_LABELS, EMPLOYEE_ROLE_LABELS, labelFor } from '@argaman/shared-types';

import { DemoDataSwitch } from '@/components/demo-data-switch';
import { useOffline } from '@/lib/offline';

/**
 * "פרופיל", from the side menu's foot (owner instruction, 2026-09-28, item
 * 7): who is signed in, the demonstration switch for staff, and the two ways
 * out — this phone, or every device the account holds.
 */
export function ProfileScreen() {
  const { actor, signOut, signOutEverywhere } = useSession();
  const offline = useOffline();
  const profile = useUiProfile();

  const employee = actor?.actor_type === 'employee' ? actor : null;
  const customer = actor?.actor_type === 'customer_user' ? actor : null;

  const unsent = offline.summary.pendingChanges + offline.summary.pendingPhotos;

  const confirm = (everywhere: boolean) => {
    Alert.alert(
      'יציאה',
      unsent > 0 ? `יש ${String(unsent)} פעולות שטרם סונכרנו. לצאת בכל זאת?` : 'לצאת מהחשבון?',
      [
        { text: 'חזרה', style: 'cancel' },
        {
          text: everywhere ? 'יציאה מכל המכשירים' : 'יציאה',
          style: 'destructive',
          onPress: () => {
            void (everywhere ? signOutEverywhere() : signOut());
          },
        },
      ],
    );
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

      {employee === null ? null : <DemoDataSwitch />}

      <Button label="יציאה" tone="secondary" onPress={() => confirm(false)} />
      {/* The answer to a lost phone: every session the account holds ends, so
          a device nobody can reach stops working at its next refresh. */}
      <Button label="יציאה מכל המכשירים" tone="danger" onPress={() => confirm(true)} />
    </ScrollView>
  );
}
