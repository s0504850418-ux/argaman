import { useCallback, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import {
  listCustomerUsers,
  sendCustomerUserPasswordReset,
  updateCustomerUser,
} from '@argaman/api-client';
import type { CustomerUserSummary } from '@argaman/api-client';
import { toggleSite } from '@argaman/client-core';
import {
  ActionRow,
  Badge,
  BottomSheet,
  Button,
  CollapsedRow,
  ErrorPanel,
  FactsCard,
  Row,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { CUSTOMER_USER_ROLE_LABELS, labelFor } from '@argaman/shared-types';

import { PhoneLink } from '@/components/phone-link';
import { SiteMultiSelect } from '@/components/site-multi-select';
import { Loaded, OwnerOnly } from '@/components/staff-ui';
import { STATUS_LABELS } from '@/lib/customer-users';
import { orDash, useAction, useSites } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One customer user (round 2c item 6): the facts in one card, the state as
 * ONE toggle, the site permissions with a search, the reset link behind its
 * own sheet, and one save.
 *
 * The two rules the list screen states hold here too, unchanged. An account
 * owner reaches every site of their customer through the customer itself,
 * so they get no site list at all — offering one would suggest the list is
 * what decides, and the API refuses it outright. And site access is
 * submitted as a complete list: an unchosen site is a revoked site.
 *
 * The reset is an operation of the identity service, performed server-side
 * (DECISIONS.md section 8): a link the provider sends to the address on the
 * record. No password appears here in either direction.
 *
 * The list endpoint answers everything with no cursor and there is no
 * single-user read, so this screen reads the list and takes its one row.
 */
export default function StaffCustomerUserScreen() {
  return (
    <OwnerOnly>
      <CustomerUserDetail />
    </OwnerOnly>
  );
}

function CustomerUserDetail() {
  const { api } = useSession();
  const { userId } = useLocalSearchParams<{ userId: string }>();

  const load = useCallback(async (): Promise<CustomerUserSummary | null> => {
    const users = await listCustomerUsers(api);
    return users.find((user) => user.id === userId) ?? null;
  }, [api, userId]);
  const state = useAsync(load, [api, userId]);

  return (
    <Loaded state={state} notFound="המשתמש לא נמצא.">
      {(user) =>
        user === null ? (
          <ScrollView contentContainerStyle={styles.content}>
            <Text style={styles.hint}>המשתמש לא נמצא.</Text>
          </ScrollView>
        ) : (
          <UserBody user={user} reload={state.reload} />
        )
      }
    </Loaded>
  );
}

function UserBody({ user, reload }: { user: CustomerUserSummary; reload: () => void }) {
  const { api } = useSession();
  const sites = useSites(api);

  const update = useAction();
  const reset = useAction();
  const [active, setActive] = useState(user.status !== 'disabled');
  const [chosen, setChosen] = useState<string[]>(user.site_ids);
  const [resetting, setResetting] = useState(false);

  const isSiteEmployee = user.role === 'site_employee';
  const customerSites = (sites.data ?? []).filter((site) => site.customer_id === user.customer_id);

  const save = () => {
    update.run(async () => {
      await updateCustomerUser(api, user.id, {
        status: active ? 'active' : 'disabled',
        // Sent only for a site employee. An account owner has no list, and
        // sending an empty one for them would be refused.
        site_ids: isSiteEmployee ? chosen : null,
      });
      reload();
    }, 'העדכון נשמר.');
  };

  const sendReset = () => {
    reset.run(async () => {
      await sendCustomerUserPasswordReset(api, user.id);
      setResetting(false);
    }, 'קישור האיפוס נשלח.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{user.full_name}</Text>
      <Badge
        label={labelFor(STATUS_LABELS, user.status)}
        tone={user.status === 'active' ? 'done' : 'cancelled'}
      />

      <FactsCard>
        <Row label="לקוח" value={user.customer_name} />
        <Row label="תפקיד" value={labelFor(CUSTOMER_USER_ROLE_LABELS, user.role)} />
        <Row label="טלפון" value={<PhoneLink phone={user.phone} />} />
        <Row label="דוא״ל" value={orDash(user.email)} />
        <Row label="מצב" value={labelFor(STATUS_LABELS, user.status)} />
        {isSiteEmployee ? null : <Row label="סניפים" value="כל סניפי הלקוח" />}
      </FactsCard>

      {update.done === null ? null : <Text style={styles.done}>{update.done}</Text>}
      {reset.done === null ? null : <Text style={styles.done}>{reset.done}</Text>}

      {isSiteEmployee ? (
        <CollapsedRow title={`סניפים (${String(chosen.length)})`}>
          <Text style={styles.hint}>
            סמנו את כל הסניפים שהמשתמש יראה. סניף שלא סומן — הגישה אליו מוסרת בשמירה.
          </Text>
          <SiteMultiSelect
            sites={customerSites}
            chosen={chosen}
            onToggle={(siteId) => setChosen((current) => toggleSite(current, siteId))}
            disabled={update.busy}
          />
        </CollapsedRow>
      ) : (
        <Text style={styles.hint}>
          בעל החשבון הראשי רואה את כל סניפי הלקוח דרך הלקוח עצמו, ולכן אין לו רשימת סניפים.
        </Text>
      )}

      {/* One toggle for the account's state — the change applies בשמירה. */}
      <View style={styles.toggleRow}>
        <Text style={styles.toggleLabel}>מצב החשבון: {active ? 'פעיל' : 'מושבת'}</Text>
        <Switch
          accessibilityLabel="מצב החשבון"
          value={active}
          onValueChange={setActive}
          disabled={update.busy}
          trackColor={{ false: palette.sand, true: palette.blue }}
          thumbColor={palette.white}
        />
      </View>

      {update.error === null ? null : (
        <ErrorPanel message={update.error} reference={update.reference} />
      )}
      <Button
        label={update.busy ? 'שולח…' : 'שמירת הפרטים'}
        onPress={save}
        disabled={update.busy}
      />

      <ActionRow
        title="שליחת קישור לאיפוס"
        explanation="המשתמש מקבל קישור לבחירת סיסמה חדשה"
        onPress={() => {
          reset.clear();
          setResetting(true);
        }}
      />

      <BottomSheet
        visible={resetting}
        title={`שליחת קישור לאיפוס — ${user.full_name}`}
        explanation="המשתמש יקבל קישור לבחירת סיסמה חדשה בכתובת הדוא״ל שברשומה; הסיסמה הנוכחית ממשיכה לעבוד עד שיחליף."
        submitLabel="שליחת הקישור"
        cancelLabel="חזרה למשתמש"
        busy={reset.busy}
        onSubmit={sendReset}
        onClose={() => setResetting(false)}
      >
        {reset.error === null ? null : (
          <ErrorPanel message={reset.error} reference={reset.reference} />
        )}
      </BottomSheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  toggleRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  toggleLabel: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
