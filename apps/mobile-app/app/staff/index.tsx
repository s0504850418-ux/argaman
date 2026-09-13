import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { Alert, ScrollView, StyleSheet, Text } from 'react-native';

import { listNotifications } from '@argaman/api-client';
import { Button, ErrorPanel, Loading, Note, useAsync, useSession } from '@argaman/mobile-core';
import { EMPLOYEE_ROLE_LABELS } from '@argaman/shared-types';

/**
 * The staff home.
 *
 * Who is signed in, whether anything is waiting in the inbox, and where the
 * rest of the work lives. Nothing here decides anything: the office and
 * management decide on the web, and this screen says so rather than offering
 * a phone-sized imitation of it.
 */
export default function StaffHomeScreen() {
  const { api, actor, signOut, signOutEverywhere } = useSession();
  const router = useRouter();

  const employee = actor?.actor_type === 'employee' ? actor : null;

  const load = useCallback(() => listNotifications(api, { limit: 1 }), [api]);
  const state = useAsync(load, [api]);

  const confirmSignOut = () => {
    Alert.alert('יציאה', 'לצאת מהחשבון?', [
      { text: 'חזרה', style: 'cancel' },
      {
        text: 'יציאה',
        style: 'destructive',
        onPress: () => {
          void signOut();
        },
      },
      {
        // The answer to a lost phone: every session the account holds ends,
        // so a device nobody can reach stops working at its next refresh.
        text: 'יציאה מכל המכשירים',
        style: 'destructive',
        onPress: () => {
          void signOutEverywhere();
        },
      },
    ]);
  };

  const unread = state.data?.unread_count ?? 0;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.greeting}>שלום {actor?.full_name ?? ''}</Text>
      {employee === null ? null : (
        <Text style={styles.muted}>{EMPLOYEE_ROLE_LABELS[employee.role]}</Text>
      )}

      <Note>
        ניהול המערכת — לקוחות, ביקורים, קריאות, אישורים וכספים — נעשה בממשק הניהול במחשב. באפליקציה
        זמינות כרגע ההודעות בלבד.
      </Note>

      {state.loading ? (
        <Loading />
      ) : state.error !== null ? (
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      ) : (
        <Button
          label={unread > 0 ? `הודעות (${String(unread)})` : 'הודעות'}
          onPress={() => router.push('/staff/notifications')}
        />
      )}

      <Button label="יציאה" tone="secondary" onPress={confirmSignOut} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb' },
  greeting: { fontSize: 22, fontWeight: '700', textAlign: 'right' },
  muted: { fontSize: 14, textAlign: 'right', opacity: 0.6 },
});
