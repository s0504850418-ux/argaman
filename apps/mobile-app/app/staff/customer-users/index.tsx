import { useCallback, useState } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import {
  inviteCustomerUser,
  listCustomerUsers,
  sendCustomerUserPasswordReset,
  updateCustomerUser,
} from '@argaman/api-client';
import type { CustomerUserSummary, SiteSummary } from '@argaman/api-client';
import { toggleSite } from '@argaman/client-core';
import {
  Badge,
  Button,
  Chip,
  Empty,
  ErrorPanel,
  Field,
  Loading,
  Row,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { CUSTOMER_USER_ROLES, CUSTOMER_USER_ROLE_LABELS, labelFor } from '@argaman/shared-types';
import type { CustomerUserRole } from '@argaman/shared-types';

import { PhoneLink } from '@/components/phone-link';
import { FilterRow, FormCard, Heading, OwnerOnly, Picker } from '@/components/staff-ui';
import { STATUS_LABELS } from '@/lib/customer-users';
import { optional, orDash, siteLabel, useAction, useSites } from '@/lib/staff';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The people on the customer's side, as Argaman manages them: the web's
 * `/customer-users`, on the phone (DECISIONS.md section 18).
 *
 * Two rules the screen has to make visible rather than merely obey. An account
 * owner reaches every site of their customer through the customer itself, so
 * they get no site list at all and the site chips are absent for those rows;
 * offering them would suggest the list is what decides, and the API refuses it
 * outright. And site access is submitted as a complete list: an unchosen site
 * is a revoked site, which is the honest way to show a permission set.
 *
 * Creating an account and sending a reset link are both operations of the
 * identity service, performed server-side with a credential that never leaves
 * it (DECISIONS.md section 8). No password appears on this screen in either
 * direction: an invitation and a reset are both a link the provider sends to
 * the address on the record, and the person chooses their own secret at the
 * far end.
 *
 * `listCustomerUsers` answers the whole list with no cursor, so it is read
 * once; the rows stay mounted through a re-read so that a row's own
 * confirmation or refusal is still there after the list refreshes under it.
 */
export default function StaffCustomerUsersScreen() {
  return (
    <OwnerOnly>
      <CustomerUsersList />
    </OwnerOnly>
  );
}

function CustomerUsersList() {
  const { api } = useSession();
  const params = useLocalSearchParams<{ site_id?: string }>();
  const [siteId, setSiteId] = useState<string | null>(
    params.site_id === undefined || params.site_id === '' ? null : params.site_id,
  );

  const sites = useSites(api);
  const load = useCallback(
    () => listCustomerUsers(api, { site_id: siteId ?? undefined }),
    [api, siteId],
  );
  const state = useAsync(load, [api, siteId]);
  const siteList = sites.data ?? [];
  const [adding, setAdding] = useState(false);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Heading
        title="משתמשי לקוח"
        description="מי מטעם הלקוחות משתמש במערכת, ולאילו סניפים יש לו גישה."
      />

      {/* The invitation opens from the top of the list (owner instruction, part F). */}
      <Button
        label={adding ? 'ביטול' : 'הזמנת משתמש לקוח'}
        tone={adding ? 'secondary' : 'primary'}
        onPress={() => setAdding((value) => !value)}
      />
      {adding ? (
        <>
          <Text style={styles.hint}>
            ההזמנה נשלחת בדוא״ל והמשתמש בוחר סיסמה בעצמו. המערכת אינה מייצרת סיסמה, אינה מציגה אחת
            ואינה שומרת אחת.
          </Text>
          <InviteCard
            sites={siteList}
            onInvited={() => {
              setAdding(false);
              state.reload();
            }}
          />
        </>
      ) : null}

      <Picker
        label="סניף"
        emptyLabel="כל הסניפים"
        options={siteList.map((site) => ({ value: site.id, label: siteLabel(site) }))}
        value={siteId}
        onChange={setSiteId}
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
      ) : state.data.length === 0 ? (
        <Empty label="אין משתמשי לקוח שעונים על הסינון הזה." />
      ) : (
        state.data.map((user) => (
          <CustomerUserCard key={user.id} user={user} sites={siteList} onSaved={state.reload} />
        ))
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

/** One customer user: who they are, the state and access the office may set, and the reset link. */
function CustomerUserCard({
  user,
  sites,
  onSaved,
}: {
  user: CustomerUserSummary;
  sites: readonly SiteSummary[];
  onSaved: () => void;
}) {
  const { api } = useSession();
  const update = useAction();
  const reset = useAction();
  const [status, setStatus] = useState<'active' | 'disabled'>(
    user.status === 'disabled' ? 'disabled' : 'active',
  );
  const [chosen, setChosen] = useState<string[]>(user.site_ids);

  const isSiteEmployee = user.role === 'site_employee';
  const customerSites = sites.filter((site) => site.customer_id === user.customer_id);
  const siteName = (id: string): string => sites.find((site) => site.id === id)?.name ?? id;

  const save = () => {
    update.run(async () => {
      await updateCustomerUser(api, user.id, {
        status,
        // Sent only for a site employee. An account owner has no list, and
        // sending an empty one for them would be refused.
        site_ids: isSiteEmployee ? chosen : null,
      });
      onSaved();
    }, 'העדכון נשמר.');
  };

  const sendReset = () => {
    reset.run(async () => {
      await sendCustomerUserPasswordReset(api, user.id);
    }, 'העדכון נשמר.');
  };

  return (
    <>
      <FormCard title={user.full_name} action={update} submitLabel="שמירת הפרטים" onSubmit={save}>
        <Row label="לקוח" value={user.customer_name} />
        <Row label="תפקיד" value={labelFor(CUSTOMER_USER_ROLE_LABELS, user.role)} />
        <Row label="טלפון" value={<PhoneLink phone={user.phone} />} />
        <Row label="דוא״ל" value={orDash(user.email)} />
        <Badge label={labelFor(STATUS_LABELS, user.status)} />
        <Row
          label="סניפים"
          value={
            user.role === 'primary_account_owner'
              ? 'כל סניפי הלקוח'
              : user.site_ids.length === 0
                ? 'אין גישה לסניף'
                : user.site_ids.map(siteName).join(', ')
          }
        />

        <Text style={styles.fieldLabel}>מצב החשבון</Text>
        <FilterRow>
          <Chip
            label="פעיל"
            active={status === 'active'}
            disabled={update.busy}
            onPress={() => setStatus('active')}
          />
          <Chip
            label="מושבת"
            active={status === 'disabled'}
            disabled={update.busy}
            onPress={() => setStatus('disabled')}
          />
        </FilterRow>

        {isSiteEmployee ? (
          <>
            <Text style={styles.fieldLabel}>סניפים מותרים — סמנו את כל הסניפים שהמשתמש יראה</Text>
            <FilterRow>
              {customerSites.map((site) => (
                <Chip
                  key={site.id}
                  role="button"
                  label={site.name}
                  active={chosen.includes(site.id)}
                  disabled={update.busy}
                  onPress={() => setChosen(toggleSite(chosen, site.id))}
                />
              ))}
            </FilterRow>
          </>
        ) : null}
      </FormCard>

      <FormCard
        title="גישה"
        action={reset}
        submitLabel="שליחת קישור לאיפוס"
        onSubmit={sendReset}
        tone="secondary"
      />
    </>
  );
}

/**
 * Creating a customer-side account.
 *
 * The site list only means anything for a site_employee: an account owner
 * reaches every site of their customer through the customer itself, so
 * choosing sites for them would create a second, divergent answer to the same
 * question. The server ignores them for that role, and this form says so
 * rather than relying on it.
 */
function InviteCard({
  sites,
  onInvited,
}: {
  sites: readonly SiteSummary[];
  onInvited: () => void;
}) {
  const { api } = useSession();
  const action = useAction();
  const [customerId, setCustomerId] = useState<string | null>(null);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<CustomerUserRole>(CUSTOMER_USER_ROLES[0]);
  const [siteIds, setSiteIds] = useState<string[]>([]);

  // One entry per customer, from the sites the caller may see, as the web's
  // customer select is built.
  const customers = [...new Map(sites.map((site) => [site.customer_id, site.customer_name]))].map(
    ([value, label]) => ({ value, label }),
  );
  const canSubmit = customerId !== null && fullName.trim() !== '' && email.trim() !== '';

  const submit = () => {
    if (customerId === null) return;
    action.run(async () => {
      await inviteCustomerUser(api, {
        customer_id: customerId,
        email: email.trim(),
        full_name: fullName.trim(),
        role,
        phone: optional(phone),
        site_ids: siteIds,
      });
      setCustomerId(null);
      setFullName('');
      setEmail('');
      setPhone('');
      setRole(CUSTOMER_USER_ROLES[0]);
      setSiteIds([]);
      onInvited();
    }, 'העדכון נשמר.');
  };

  return (
    <FormCard
      title="משתמש חדש"
      action={action}
      submitLabel="שליחת הזמנה"
      onSubmit={submit}
      disabled={!canSubmit}
    >
      <Picker
        label="לקוח"
        options={customers}
        value={customerId}
        onChange={setCustomerId}
        disabled={action.busy}
      />
      <Field label="שם מלא" value={fullName} onChangeText={setFullName} editable={!action.busy} />
      <Field
        label="דוא״ל"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        editable={!action.busy}
      />
      <Field label="טלפון" value={phone} onChangeText={setPhone} editable={!action.busy} />
      <Text style={styles.fieldLabel}>תפקיד</Text>
      <FilterRow>
        {CUSTOMER_USER_ROLES.map((value) => (
          <Chip
            key={value}
            label={CUSTOMER_USER_ROLE_LABELS[value]}
            active={role === value}
            disabled={action.busy}
            onPress={() => setRole(value)}
          />
        ))}
      </FilterRow>
      <Text style={styles.fieldLabel}>סניפים — לעובד בסניף בלבד</Text>
      <FilterRow>
        {sites.map((site) => (
          <Chip
            key={site.id}
            role="button"
            label={siteLabel(site)}
            active={siteIds.includes(site.id)}
            disabled={action.busy}
            onPress={() => setSiteIds(toggleSite(siteIds, site.id))}
          />
        ))}
      </FilterRow>
    </FormCard>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  fieldLabel: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
});
