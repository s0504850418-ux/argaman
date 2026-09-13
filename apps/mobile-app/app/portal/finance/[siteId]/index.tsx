import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listSiteCharges } from '@argaman/api-client';
import type { ChargeStatus } from '@argaman/shared-types';
import {
  Badge,
  Card,
  Chip,
  Empty,
  ErrorPanel,
  Loading,
  Note,
  Row,
  formatInstant,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import {
  CHARGE_STATUS_LABELS,
  CHARGE_STATUSES,
  CHARGE_TYPE_LABELS,
  labelFor,
} from '@argaman/shared-types';

import { ACCOUNT_OWNER_ONLY, isAccountOwner } from '@/lib/actor';
import { chargePeriod, isInCredit, unpaidCount } from '@/lib/charges';

/**
 * One site's charges, newest first.
 *
 * A charge is issued from something that happened — a month of the plan, an
 * approved overage, an emergency, quoted work — and each carries the terms as
 * they stood when it was issued. A plan that changes afterwards never rewrites
 * an invoice that was already sent, which is why the period and the amount on
 * an old charge stay as they are.
 */
export default function SiteChargesScreen() {
  const { api, actor } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ siteId: string }>();
  const siteId = params.siteId;
  const mayRead = isAccountOwner(actor);

  const [status, setStatus] = useState<ChargeStatus | null>(null);

  const load = useCallback(async () => {
    if (!mayRead) return null;
    return listSiteCharges(api, siteId, { limit: 50, ...(status === null ? {} : { status }) });
  }, [api, siteId, status, mayRead]);

  const state = useAsync(load, [api, siteId, status, mayRead]);

  if (!mayRead) {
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
          message={state.error ?? 'לא ניתן לטעון את החיובים.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const charges = state.data;
  const owed = unpaidCount(charges.items);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Card>
        <Row
          label={isInCredit(charges.outstanding_balance) ? 'יתרת זכות' : 'יתרה לתשלום'}
          value={formatMoney(charges.outstanding_balance)}
        />
        <Row label="חיובים פתוחים בעמוד" value={String(owed)} />
      </Card>

      <View style={styles.filters}>
        <Chip label="הכל" active={status === null} onPress={() => setStatus(null)} />
        {CHARGE_STATUSES.map((value) => (
          <Chip
            key={value}
            label={CHARGE_STATUS_LABELS[value]}
            active={status === value}
            onPress={() => setStatus(value)}
          />
        ))}
      </View>

      {charges.items.length === 0 ? (
        <Empty label="אין חיובים להצגה." />
      ) : (
        charges.items.map((charge) => {
          const period = chargePeriod(charge);
          return (
            <Card
              key={charge.id}
              onPress={() => router.push(`/portal/finance/${siteId}/${charge.id}`)}
            >
              <Text style={styles.title}>{labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}</Text>
              {period === null ? null : <Text style={styles.meta}>{period}</Text>}
              <Row label="סכום כולל מע״מ" value={formatMoney(charge.total)} />
              <Row label="הונפק" value={formatInstant(charge.created_at)} />
              <Badge label={labelFor(CHARGE_STATUS_LABELS, charge.status)} />
            </Card>
          );
        })
      )}

      {charges.next_cursor === null ? null : (
        <Note>מוצגים החיובים האחרונים. לרשימה מלאה פנו למשרד.</Note>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb' },
  padded: { flex: 1, padding: 16 },
  filters: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  meta: { fontSize: 13, textAlign: 'right', opacity: 0.6 },
});
