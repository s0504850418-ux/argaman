import { Fragment, useCallback, useMemo, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listCustomerUsers } from '@argaman/api-client';
import type { CustomerUserSummary } from '@argaman/api-client';
import { businessSiteTitle } from '@argaman/client-core';
import {
  Button,
  ClosedSelect,
  Empty,
  ErrorPanel,
  FilterButton,
  FilterSheet,
  ListRow,
  Loading,
  SearchField,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { CUSTOMER_USER_ROLES, CUSTOMER_USER_ROLE_LABELS, labelFor } from '@argaman/shared-types';

import { Heading, OwnerOnly } from '@/components/staff-ui';
import { STATUS_LABELS } from '@/lib/customer-users';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The people on the customer's side, as Argaman manages them: the web's
 * `/customer-users`, on the phone (DECISIONS.md section 18; reshaped round
 * 2c item 6).
 *
 * A grouped list, customer ← user (principle 9's flattening applied to
 * people): a customer with several users is a heading with a compact row
 * per user; a customer with ONE user is one row, "לקוח · משתמש", joined the
 * way businessSiteTitle joins. Each row carries only what identifies —
 * name, the role in the account, the active/disabled tag — and pressing it
 * opens the user's own screen, where the state, the sites and the reset
 * link live.
 *
 * One search box, one filter button (customer, role, active/disabled as
 * closed selects). The list endpoint answers everything with no cursor, so
 * the narrowing is done here, over what was read once.
 *
 * Inviting a user is its own screen (`/staff/customer-users/new`): a guided
 * form is a complex flow, not a sheet.
 */
export default function StaffCustomerUsersScreen() {
  return (
    <OwnerOnly>
      <CustomerUsersList />
    </OwnerOnly>
  );
}

interface Filters {
  customerId: string | null;
  role: string | null;
  status: string | null;
}

const NO_FILTERS: Filters = { customerId: null, role: null, status: null };

function activeCount(filters: Filters): number {
  return [filters.customerId, filters.role, filters.status].filter((it) => it !== null).length;
}

function CustomerUsersList() {
  const { api } = useSession();
  const router = useRouter();

  const load = useCallback(() => listCustomerUsers(api), [api]);
  const state = useAsync(load, [api]);

  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [draft, setDraft] = useState<Filters>(NO_FILTERS);

  const users = state.data ?? [];

  // One entry per customer, from the users themselves, for the filter.
  const customerOptions = useMemo(
    () =>
      [...new Map(users.map((user) => [user.customer_id, user.customer_name]))].map(
        ([value, label]) => ({ value, label }),
      ),
    [users],
  );

  const needle = query.trim();
  const shown = users.filter((user) => {
    if (filters.customerId !== null && user.customer_id !== filters.customerId) return false;
    if (filters.role !== null && user.role !== filters.role) return false;
    if (filters.status !== null && user.status !== filters.status) return false;
    if (needle === '') return true;
    return (
      user.full_name.includes(needle) ||
      user.customer_name.includes(needle) ||
      (user.email ?? '').includes(needle) ||
      (user.phone ?? '').includes(needle)
    );
  });

  // Customer ← users, in the rows' own order; one user flattens to one row.
  const groups = useMemo(() => {
    const order: string[] = [];
    const byCustomer = new Map<string, { name: string; users: CustomerUserSummary[] }>();
    for (const user of shown) {
      let bucket = byCustomer.get(user.customer_id);
      if (bucket === undefined) {
        bucket = { name: user.customer_name, users: [] };
        byCustomer.set(user.customer_id, bucket);
        order.push(user.customer_id);
      }
      bucket.users.push(user);
    }
    return order.map((customerId) => {
      const bucket = byCustomer.get(customerId)!;
      return { customerId, name: bucket.name, users: bucket.users };
    });
  }, [shown]);

  const openUser = (user: CustomerUserSummary) => {
    router.push(`/staff/customer-users/${user.id}`);
  };

  const userRow = (user: CustomerUserSummary, title: string) => (
    <ListRow
      key={user.id}
      title={title}
      badge={labelFor(STATUS_LABELS, user.status)}
      badgeTone={user.status === 'active' ? 'done' : 'cancelled'}
      line2={labelFor(CUSTOMER_USER_ROLE_LABELS, user.role)}
      onPress={() => openUser(user)}
    />
  );

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Button label="הזמנת משתמש לקוח" onPress={() => router.push('/staff/customer-users/new')} />

      <SearchField value={query} onChangeText={setQuery} />
      <FilterButton
        activeCount={activeCount(filters)}
        onPress={() => {
          setDraft(filters);
          setSheetOpen(true);
        }}
      />
      <FilterSheet
        visible={sheetOpen}
        activeCount={activeCount(filters)}
        onApply={() => {
          setFilters(draft);
          setSheetOpen(false);
        }}
        onClear={() => {
          setDraft(NO_FILTERS);
          setFilters(NO_FILTERS);
          setSheetOpen(false);
        }}
        onClose={() => setSheetOpen(false)}
      >
        <ClosedSelect
          label="לקוח"
          value={draft.customerId}
          onChange={(next) => setDraft((current) => ({ ...current, customerId: next }))}
          placeholder="כל הלקוחות"
          options={customerOptions}
        />
        <ClosedSelect
          label="תפקיד בחשבון"
          value={draft.role}
          onChange={(next) => setDraft((current) => ({ ...current, role: next }))}
          placeholder="כל התפקידים"
          options={CUSTOMER_USER_ROLES.map((value) => ({
            value,
            label: CUSTOMER_USER_ROLE_LABELS[value],
          }))}
        />
        <ClosedSelect
          label="מצב החשבון"
          value={draft.status}
          onChange={(next) => setDraft((current) => ({ ...current, status: next }))}
          placeholder="כל המצבים"
          options={[
            { value: 'active', label: 'פעיל' },
            { value: 'disabled', label: 'מושבת' },
          ]}
        />
      </FilterSheet>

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
      ) : shown.length === 0 ? (
        <Empty label="אין משתמשי לקוח שעונים על הסינון הזה." />
      ) : (
        groups.map((group) => {
          const only = group.users.length === 1 ? group.users[0] : undefined;
          if (only !== undefined) {
            // One user: one row, "לקוח · משתמש" — no heading of one.
            return userRow(only, businessSiteTitle(group.name, only.full_name));
          }
          return (
            <Fragment key={group.customerId}>
              <Text style={styles.groupTitle} accessibilityRole="header">
                {group.name}
              </Text>
              {group.users.map((user) => userRow(user, user.full_name))}
            </Fragment>
          );
        })
      )}

      <Heading title="בעל חשבון ראשי" />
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
  groupTitle: {
    fontSize: T.body,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'right',
    marginTop: 6,
  },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
