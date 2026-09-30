import { useCallback, useEffect, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listCustomerUsers, listSites, updateCustomerUser } from '@argaman/api-client';
import {
  Button,
  Card,
  Chip,
  ErrorPanel,
  Loading,
  Note,
  Row,
  SectionTitle,
  displayMessage,
  errorReference,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { ACCOUNT_STATUS_LABELS, CUSTOMER_USER_ROLE_LABELS, labelFor } from '@argaman/shared-types';

import {
  ACCOUNT_OWNER_ONLY,
  accessChanged,
  isAccountOwner,
  reachesEverySite,
  toggleSite,
} from '@argaman/client-core';

import { PhoneLink } from '@/components/phone-link';

import { nativeFonts, palette, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;
/**
 * One colleague, and the branches they may see.
 *
 * The list is sent whole rather than as an addition or a removal: the server
 * replaces the set, which is the only way for two people editing at once to end
 * up with a state either of them intended. Sending it unchanged is avoided,
 * because a permission change is audited and an entry describing a change that
 * did not happen makes the log harder to read than the thing it records.
 */
export default function TeamMemberScreen() {
  const { api, actor } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const userId = params.id;
  const mayManage = isAccountOwner(actor);

  const [chosen, setChosen] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!mayManage) return null;
    const [users, sites] = await Promise.all([
      listCustomerUsers(api),
      listSites(api, { limit: 100 }),
    ]);
    const user = users.find((candidate) => candidate.id === userId) ?? null;
    return { user, sites: sites.items };
  }, [api, userId, mayManage]);

  const state = useAsync(load, [api, userId, mayManage]);

  // The chosen set starts as what the person already has. Held in state rather
  // than derived, because it is what the account owner is editing.
  const loadedIds = state.data?.user?.site_ids;
  useEffect(() => {
    if (loadedIds !== undefined) setChosen([...loadedIds]);
  }, [loadedIds]);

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
          message={state.error ?? 'המשתמש לא נמצא.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const { user, sites } = state.data;

  if (user === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel message="המשתמש לא נמצא." />
      </View>
    );
  }

  const selection = chosen ?? user.site_ids;
  const dirty = accessChanged(user.site_ids, selection);

  const save = () => {
    if (busy || !dirty) return;
    setBusy(true);
    setError(null);
    setReference(null);
    setSaved(false);

    updateCustomerUser(api, user.id, { site_ids: selection })
      .then(() => {
        setSaved(true);
        state.reload();
      })
      .catch((thrown: unknown) => {
        setError(displayMessage(thrown));
        setReference(errorReference(thrown));
      })
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{user.full_name}</Text>

      <Card>
        <Row label="הרשאה" value={labelFor(CUSTOMER_USER_ROLE_LABELS, user.role)} />
        {user.email === null ? null : <Row label="דואר אלקטרוני" value={user.email} />}
        {user.phone === null ? null : (
          <Row label="טלפון" value={<PhoneLink phone={user.phone} />} />
        )}
        <Row label="מצב החשבון" value={labelFor(ACCOUNT_STATUS_LABELS, user.status)} />
      </Card>

      {reachesEverySite(user) ? (
        <Note>
          בעל חשבון ראשי נכנס לכל הסניפים של הלקוח דרך הלקוח עצמו, ולכן אין לו רשימת סניפים לעריכה.
        </Note>
      ) : (
        <>
          <SectionTitle>סניפים מותרים</SectionTitle>
          <View style={styles.choices}>
            {sites.map((site) => (
              <Chip
                key={site.id}
                role="button"
                label={site.name}
                active={selection.includes(site.id)}
                disabled={busy}
                onPress={() => setChosen(toggleSite(selection, site.id))}
              />
            ))}
          </View>

          {selection.length === 0 ? (
            <Note>ללא סניפים, העובד לא יראה ביקורים או קריאות כלל.</Note>
          ) : null}

          {error === null ? null : <ErrorPanel message={error} reference={reference} />}
          {saved && !dirty ? <Note>ההרשאות נשמרו.</Note> : null}

          <Button
            label={busy ? 'שומר…' : 'שמירת ההרשאות'}
            onPress={save}
            disabled={busy || !dirty}
          />
        </>
      )}

      <Note>השבתת חשבון, שינוי הרשאה ואיפוס סיסמה מתבצעים על ידי ארגמן בלבד. פנו למשרד.</Note>

      <Button label="חזרה לרשימה" tone="secondary" onPress={() => router.push('/portal/team')} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  choices: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
});
