import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';

import { listCustomerUsers, listSites } from '@argaman/api-client';
import {
  Empty,
  ErrorPanel,
  ListRow,
  Loading,
  Note,
  SectionTitle,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { ACCOUNT_STATUS_LABELS, CUSTOMER_USER_ROLE_LABELS, labelFor } from '@argaman/shared-types';

import { ACCOUNT_OWNER_ONLY, isAccountOwner, reachesEverySite } from '@argaman/client-core';

import { palette } from '@argaman/design-tokens';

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
            ? 'כל הסניפים של הלקוח'
            : user.site_ids.length === 0
              ? 'לא הוגדרו סניפים'
              : user.site_ids.map((id) => names.get(id) ?? 'סניף').join(' · ');

          const role = labelFor(CUSTOMER_USER_ROLE_LABELS, user.role);
          return (
            <ListRow
              key={user.id}
              title={user.full_name}
              badge={user.status === 'active' ? role : labelFor(ACCOUNT_STATUS_LABELS, user.status)}
              badgeTone={user.status === 'active' ? 'planned' : 'cancelled'}
              line2={user.email === null ? role : `${role} · ${user.email}`}
              line3={reach}
              {...(everySite ? {} : { onPress: () => router.push(`/portal/team/${user.id}`) })}
            />
          );
        })
      )}

      <SectionTitle>מה נעשה מכאן ומה לא</SectionTitle>
      <Note>
        מכאן נקבע לאילו סניפים כל עובד נכנס. פתיחת משתמש חדש, איפוס סיסמה, שינוי הרשאה והשבתת חשבון
        מתבצעים על ידי ארגמן — פנו למשרד.
      </Note>
      <Note>
        בעל החשבון הראשי רואה את כל הסניפים של הלקוח, ולכן אין לו רשימת סניפים שניתן לערוך.
      </Note>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
});
