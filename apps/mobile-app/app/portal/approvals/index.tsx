import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listOverages, listSites } from '@argaman/api-client';
import type { OverageSummary } from '@argaman/api-client';
import {
  Badge,
  Card,
  Empty,
  ErrorPanel,
  LoadMore,
  Loading,
  Note,
  Row,
  SectionTitle,
  formatInstant,
  formatMinutes,
  formatMoney,
  useAsync,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { OVERAGE_STATUS_LABELS, labelFor } from '@argaman/shared-types';

import { ACCOUNT_OWNER_ONLY, awaitingDecision, isAccountOwner } from '@argaman/client-core';

import { nativeFonts, palette, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;
/**
 * Extra time that needs the account owner's agreement before it is billed.
 *
 * A technician on site who finds the job is larger than the plan covers raises
 * an overage rather than working on and invoicing afterwards; nothing here
 * becomes a charge until somebody agrees to it, and no amount of silence
 * counts as agreement. What silence does cause is the office telephoning
 * instead — that is the manual route, and a request that has gone down it
 * appears here as no longer this screen's decision.
 *
 * Only the account owner sees any of it. A site employee raising a ticket is
 * ordinary work; committing their employer to a payment is not.
 */
export default function ApprovalsScreen() {
  const { api, actor } = useSession();
  const router = useRouter();
  const mayDecide = isAccountOwner(actor);

  const load = useCallback(async () => {
    // Asked only when the answer is allowed to exist. Firing the request for a
    // site employee would spend a round trip to be refused, and the refusal
    // would read as a fault rather than as the rule it is.
    if (!mayDecide) return null;

    // The customer's own sites, for their names: bounded by the contract,
    // not by a cursor.
    const sites = await listSites(api, { limit: 100 });
    return { names: new Map(sites.items.map((site) => [site.id, site.name])) };
  }, [api, mayDecide]);

  const state = useAsync(load, [api, mayDecide]);

  const loadOverages = useCallback(
    (cursor: string | null) =>
      mayDecide
        ? listOverages(api, { cursor, limit: 50 })
        : Promise.resolve({ items: [] as OverageSummary[] }),
    [api, mayDecide],
  );
  const overages = usePagedList(loadOverages, [api, mayDecide]);

  if (!mayDecide) {
    return (
      <View style={styles.padded}>
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </View>
    );
  }

  if (state.loading || overages.loading) return <Loading />;

  if (state.error !== null || state.data === null || overages.error !== null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={state.error ?? overages.error ?? 'לא ניתן לטעון את הבקשות.'}
          reference={state.errorReference ?? overages.errorReference}
          onRetry={() => {
            state.reload();
            overages.reload();
          }}
        />
      </View>
    );
  }

  const { names } = state.data;
  const items = overages.items;
  const waiting = awaitingDecision(items);
  const settled = items.filter((item) => item.status !== 'pending_customer_approval');

  const card = (overage: OverageSummary, pressable: boolean) => (
    <Card
      key={overage.id}
      {...(pressable ? { onPress: () => router.push(`/portal/approvals/${overage.id}`) } : {})}
    >
      <Text style={styles.title}>{names.get(overage.site_id) ?? 'סניף'}</Text>
      <Row label="תוספת זמן" value={formatMinutes(overage.estimated_extra_minutes)} />
      <Row label="עלות מוערכת" value={formatMoney(overage.estimated_extra_cost)} />
      <Row label="נפתחה" value={formatInstant(overage.created_at)} />
      <Badge label={labelFor(OVERAGE_STATUS_LABELS, overage.status)} />
    </Card>
  );

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <SectionTitle>ממתין להחלטתכם</SectionTitle>
      {waiting.length === 0 ? (
        <Empty label="אין בקשות שממתינות לאישור." />
      ) : (
        waiting.map((overage) => card(overage, true))
      )}

      <SectionTitle>בקשות קודמות</SectionTitle>
      {settled.length === 0 ? (
        <Note>עדיין לא נרשמו בקשות לתוספת זמן בסניפים שלכם.</Note>
      ) : (
        <>
          {/*
            Not pressable: the decision on these is made, and opening a record
            only to be told the buttons are gone is a worse answer than the
            status word already on the card.
          */}
          {settled.map((overage) => card(overage, false))}
          <Note>
            בקשה שלא נענתה בזמן עוברת לטיפול המשרד, ואז ההחלטה נרשמת בשיחה ולא כאן. גם אז נדרש אישור
            — אין מסלול שבו חריגה מאושרת מאליה.
          </Note>
        </>
      )}
      <LoadMore state={overages} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
});
