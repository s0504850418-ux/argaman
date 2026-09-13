import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listCustomerUsers, listSites } from '@argaman/api-client';
import {
  Badge,
  Card,
  Empty,
  ErrorPanel,
  Loading,
  Note,
  Row,
  SectionTitle,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { CUSTOMER_USER_ROLE_LABELS, labelFor } from '@argaman/shared-types';

import { ACCOUNT_OWNER_ONLY, isAccountOwner } from '@/lib/actor';
import { reachesEverySite } from '@/lib/site-access';

/**
 * The people in this organisation, and which branches each of them sees.
 *
 * The account owner holds exactly one authority here — which sites a colleague
 * can reach. They cannot disable an account, cannot change a role and cannot
 * create a person: those are Argaman's, and creating an account touches the
 * identity service, which has no endpoint in this system at all. The screen
 * says so rather than showing controls that would be refused.
 */
export default function TeamScreen() {
  const { api, actor } = useSession();
  const router = useRouter();
  const mayManage = isAccountOwner(actor);

  const load = useCallback(async () => {
    if (!mayManage) return null;
    const [users, sites] = await Promise.all([
      listCustomerUsers(api),
      listSites(api, { limit: 100 }),
    ]);
    return { users, names: new Map(sites.items.map((site) => [site.id, site.name])) };
  }, [api, mayManage]);

  const state = useAsync(load, [api, mayManage]);

  if (!mayManage) {
    return (
      <View style={styles.padded}>
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </View>
    );
  }

  if (state.loading) return <Loading />;

  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={state.error ?? 'לא ניתן לטעון את המשתמשים.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const { users, names } = state.data;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {users.length === 0 ? (
        <Empty label="אין משתמשים להצגה." />
      ) : (
        users.map((user) => {
          const everySite = reachesEverySite(user);
          const reach = everySite
            ? 'כל האתרים של הלקוח'
            : user.site_ids.length === 0
              ? 'לא הוגדרו אתרים'
              : user.site_ids.map((id) => names.get(id) ?? 'אתר').join(' · ');

          return (
            <Card
              key={user.id}
              {...(everySite ? {} : { onPress: () => router.push(`/portal/team/${user.id}`) })}
            >
              <Text style={styles.title}>{user.full_name}</Text>
              {user.email === null ? null : <Text style={styles.meta}>{user.email}</Text>}
              <Row label="הרשאה" value={labelFor(CUSTOMER_USER_ROLE_LABELS, user.role)} />
              <Row label="אתרים" value={reach} />
              {user.status === 'active' ? null : <Badge label="מושבת" />}
            </Card>
          );
        })
      )}

      <SectionTitle>מה נעשה מכאן ומה לא</SectionTitle>
      <Note>
        מכאן נקבע לאילו אתרים כל עובד נכנס. פתיחת משתמש חדש, איפוס סיסמה, שינוי הרשאה והשבתת חשבון
        מתבצעים על ידי ארגמן — פנו למשרד.
      </Note>
      <Note>בעל החשבון הראשי רואה את כל האתרים של הלקוח, ולכן אין לו רשימת אתרים שניתן לערוך.</Note>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb' },
  padded: { flex: 1, padding: 16 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  meta: { fontSize: 13, textAlign: 'right', opacity: 0.6 },
});
