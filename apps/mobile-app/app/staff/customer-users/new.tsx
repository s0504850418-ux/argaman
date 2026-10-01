import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { inviteCustomerUser } from '@argaman/api-client';
import { toggleSite } from '@argaman/client-core';
import { Button, Card, ClosedSelect, ErrorPanel, Field, useSession } from '@argaman/mobile-core';
import { CUSTOMER_USER_ROLES, CUSTOMER_USER_ROLE_LABELS } from '@argaman/shared-types';
import type { CustomerUserRole } from '@argaman/shared-types';

import { SiteMultiSelect } from '@/components/site-multi-select';
import { OwnerOnly } from '@/components/staff-ui';
import { optional, useAction, useSites } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Creating a customer-side account (round 2c item 6: the invitation left
 * the list screen for its own screen — a guided form is a complex flow,
 * never a sheet).
 *
 * The invitation is an operation of the identity service, performed
 * server-side (DECISIONS.md section 8): it is sent by mail and the person
 * chooses their own secret at the far end. The system generates no
 * password, shows none and stores none.
 *
 * The site list only means anything for a site_employee: an account owner
 * reaches every site of their customer through the customer itself, so
 * choosing sites for them would create a second, divergent answer to the
 * same question. The server ignores them for that role, and this form hides
 * the list rather than relying on it.
 */
export default function NewCustomerUserScreen() {
  return (
    <OwnerOnly>
      <InviteForm />
    </OwnerOnly>
  );
}

function InviteForm() {
  const { api } = useSession();
  const router = useRouter();
  // The business screen opens this form with its business already chosen
  // (fix run 2026-10-01, finding 21).
  const params = useLocalSearchParams<{ customer_id?: string }>();
  const sites = useSites(api);
  const action = useAction();

  const [customerId, setCustomerId] = useState<string | null>(
    typeof params.customer_id === 'string' && params.customer_id !== '' ? params.customer_id : null,
  );
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<CustomerUserRole>(CUSTOMER_USER_ROLES[0]);
  const [siteIds, setSiteIds] = useState<string[]>([]);

  const siteList = sites.data ?? [];
  // One entry per customer, from the sites the caller may see, as the web's
  // customer select is built.
  const customers = [
    ...new Map(siteList.map((site) => [site.customer_id, site.customer_name])),
  ].map(([value, label]) => ({ value, label }));
  const customerSites =
    customerId === null ? [] : siteList.filter((site) => site.customer_id === customerId);
  const isSiteEmployee = role === 'site_employee';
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
        site_ids: isSiteEmployee ? siteIds : [],
      });
      router.replace('/staff/customer-users');
      return 'ההזמנה נשלחה.';
    });
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        ההזמנה נשלחת בדוא״ל והמשתמש בוחר סיסמה בעצמו. המערכת אינה מייצרת סיסמה, אינה מציגה אחת ואינה
        שומרת אחת.
      </Text>
      <Card>
        <Text style={styles.cardTitle}>משתמש חדש</Text>
        <ClosedSelect
          label="לקוח"
          options={customers}
          value={customerId}
          onChange={(next) => {
            setCustomerId(next);
            setSiteIds([]);
          }}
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
        <ClosedSelect
          label="תפקיד בחשבון"
          options={CUSTOMER_USER_ROLES.map((value) => ({
            value,
            label: CUSTOMER_USER_ROLE_LABELS[value],
          }))}
          value={role}
          onChange={(next) => {
            const found = CUSTOMER_USER_ROLES.find((it) => it === next);
            if (found !== undefined) setRole(found);
          }}
          disabled={action.busy}
        />
        {isSiteEmployee ? (
          <>
            <Text style={styles.hint}>
              {customerId === null
                ? 'בחרו לקוח כדי לסמן את הסניפים שהמשתמש יראה.'
                : 'סמנו את כל הסניפים שהמשתמש יראה.'}
            </Text>
            {customerId === null ? null : (
              <SiteMultiSelect
                sites={customerSites}
                chosen={siteIds}
                onToggle={(siteId) => setSiteIds((current) => toggleSite(current, siteId))}
                disabled={action.busy}
              />
            )}
          </>
        ) : (
          <Text style={styles.hint}>בעל חשבון ראשי רואה את כל סניפי הלקוח — אין רשימה לסמן.</Text>
        )}
        {action.error === null ? null : (
          <ErrorPanel message={action.error} reference={action.reference} />
        )}
        <Button
          label={action.busy ? 'שולח…' : 'שליחת הזמנה'}
          onPress={submit}
          disabled={!canSubmit || action.busy}
        />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  cardTitle: {
    fontSize: T.cardTitle,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'right',
  },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
