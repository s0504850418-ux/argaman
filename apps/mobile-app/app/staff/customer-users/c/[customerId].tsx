import { useCallback } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listCustomerUsers } from '@argaman/api-client';
import {
  ActionRow,
  Empty,
  ErrorPanel,
  ListRow,
  Loading,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { CUSTOMER_USER_ROLE_LABELS, labelFor } from '@argaman/shared-types';

import { OwnerOnly } from '@/components/staff-ui';
import { STATUS_LABELS } from '@/lib/customer-users';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One business's users (fix run 2026-10-01, finding 21): the rows say who,
 * their role in the account and whether the account stands; a row opens the
 * existing per-user screen unchanged, and the invitation lives here, with
 * the business already chosen. No permission, reset or access logic moved.
 */
export default function BusinessUsersScreen() {
  return (
    <OwnerOnly>
      <BusinessUsers />
    </OwnerOnly>
  );
}

function BusinessUsers() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ customerId: string }>();
  const customerId = params.customerId ?? '';

  const load = useCallback(() => listCustomerUsers(api), [api]);
  const state = useAsync(load, [api]);

  const users = (state.data ?? []).filter((user) => user.customer_id === customerId);
  const businessName = users[0]?.customer_name ?? null;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {businessName === null ? null : (
        <Text style={styles.heading} accessibilityRole="header">
          {businessName}
        </Text>
      )}

      <ActionRow
        title="הזמנת משתמש לקוח"
        explanation="ההזמנה נשלחת בדוא״ל והמשתמש בוחר סיסמה בעצמו"
        onPress={() => router.push(`/staff/customer-users/new?customer_id=${customerId}`)}
      />

      {state.data === null ? (
        state.loading ? (
          <Loading />
        ) : (
          <ErrorPanel
            message={state.error ?? 'משתמשי הלקוח לא נטענו.'}
            reference={state.errorReference}
            onRetry={state.reload}
          />
        )
      ) : users.length === 0 ? (
        <Empty label="אין משתמשים." />
      ) : (
        users.map((user) => (
          <ListRow
            key={user.id}
            title={user.full_name}
            badge={labelFor(STATUS_LABELS, user.status)}
            badgeTone={user.status === 'active' ? 'done' : 'cancelled'}
            line2={labelFor(CUSTOMER_USER_ROLE_LABELS, user.role)}
            onPress={() => router.push(`/staff/customer-users/${user.id}`)}
          />
        ))
      )}

      <Text style={styles.hint}>
        בעל החשבון הראשי רואה את כל סניפי הלקוח שלו דרך הלקוח עצמו, ולכן אין לו רשימת סניפים ואי
        אפשר להגדיר לו אחת. הוא גם זה שמנהל את הרשאות הסניפים של עובדי הלקוח מטעמו, באפליקציית
        הלקוח.
      </Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: {
    fontSize: T.cardTitle,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'right',
  },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
