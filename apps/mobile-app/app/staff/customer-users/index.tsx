import { useCallback, useMemo, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listCustomerUsers, listCustomers } from '@argaman/api-client';
import type { CustomerUserSummary } from '@argaman/api-client';
import {
  Empty,
  ErrorPanel,
  ListRow,
  Loading,
  SearchField,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { CUSTOMER_USER_ROLE_LABELS, hebrewCount, labelFor } from '@argaman/shared-types';

import { OwnerOnly } from '@/components/staff-ui';
import { STATUS_LABELS } from '@/lib/customer-users';
import { PAGE_LIMIT } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The people on the customer's side — reshaped in the fix run of 2026-10-01
 * (finding 21): this first screen is the BUSINESSES alone (name, how many
 * users, a chevron; one row per business even with one user, and a business
 * with nobody says so), a business opens to its own users, and a user opens
 * to the existing per-user screen unchanged. The search here finds a
 * business and a user alike — name, email or telephone — and opens straight
 * into either. Inviting a user is an action inside the business's screen.
 */
export default function StaffCustomerUsersScreen() {
  return (
    <OwnerOnly>
      <BusinessList />
    </OwnerOnly>
  );
}

function BusinessList() {
  const { api } = useSession();
  const router = useRouter();

  const load = useCallback(
    () =>
      Promise.all([
        listCustomerUsers(api),
        listCustomers(api, { limit: PAGE_LIMIT }).then((page) => page.items),
      ]),
    [api],
  );
  const state = useAsync(load, [api]);
  const [query, setQuery] = useState('');

  const users = state.data?.[0] ?? [];
  const customers = state.data?.[1] ?? [];

  const businesses = useMemo(() => {
    const rows = [...customers]
      .sort((a, b) => a.name.localeCompare(b.name, 'he'))
      .map((customer) => ({
        id: customer.id,
        name: customer.name,
        count: users.filter((user) => user.customer_id === customer.id).length,
      }));
    // A business only the user list knows still gets its row rather than
    // losing its people.
    for (const user of users) {
      if (!rows.some((row) => row.id === user.customer_id)) {
        rows.push({
          id: user.customer_id,
          name: user.customer_name,
          count: users.filter((candidate) => candidate.customer_id === user.customer_id).length,
        });
      }
    }
    return rows;
  }, [customers, users]);

  const needle = query.trim();
  const matchingBusinesses =
    needle === '' ? businesses : businesses.filter((business) => business.name.includes(needle));
  const matchingUsers =
    needle === ''
      ? []
      : users.filter(
          (user) =>
            user.full_name.includes(needle) ||
            (user.email ?? '').includes(needle) ||
            (user.phone ?? '').includes(needle),
        );

  const userRow = (user: CustomerUserSummary) => (
    <ListRow
      key={user.id}
      title={`${user.customer_name} · ${user.full_name}`}
      badge={labelFor(STATUS_LABELS, user.status)}
      badgeTone={user.status === 'active' ? 'done' : 'cancelled'}
      line2={labelFor(CUSTOMER_USER_ROLE_LABELS, user.role)}
      onPress={() => router.push(`/staff/customer-users/${user.id}`)}
    />
  );

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <SearchField value={query} onChangeText={setQuery} placeholder="חיפוש עסק או משתמש" />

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
      ) : needle === '' ? (
        matchingBusinesses.length === 0 ? (
          <Empty label="אין עסקים להצגה." />
        ) : (
          matchingBusinesses.map((business) => (
            <ListRow
              key={business.id}
              title={business.name}
              line2={
                business.count === 0
                  ? 'אין משתמשים'
                  : hebrewCount(business.count, 'משתמש אחד', 'משתמשים')
              }
              onPress={() => router.push(`/staff/customer-users/c/${business.id}`)}
            />
          ))
        )
      ) : matchingBusinesses.length === 0 && matchingUsers.length === 0 ? (
        <Empty label="אין עסק או משתמש שעונים על החיפוש." />
      ) : (
        <>
          {matchingBusinesses.length > 0 ? (
            <>
              <Text style={styles.groupTitle} accessibilityRole="header">
                עסקים
              </Text>
              {matchingBusinesses.map((business) => (
                <ListRow
                  key={business.id}
                  title={business.name}
                  line2={
                    business.count === 0
                      ? 'אין משתמשים'
                      : hebrewCount(business.count, 'משתמש אחד', 'משתמשים')
                  }
                  onPress={() => router.push(`/staff/customer-users/c/${business.id}`)}
                />
              ))}
            </>
          ) : null}
          {matchingUsers.length > 0 ? (
            <>
              <Text style={styles.groupTitle} accessibilityRole="header">
                משתמשים
              </Text>
              {matchingUsers.map(userRow)}
            </>
          ) : null}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  groupTitle: {
    fontSize: T.body,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'right',
    marginTop: 6,
  },
});
