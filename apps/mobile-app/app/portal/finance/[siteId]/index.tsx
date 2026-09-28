import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listSiteCharges } from '@argaman/api-client';
import type { SiteCharges } from '@argaman/api-client';
import type { ChargeStatus } from '@argaman/shared-types';
import {
  Badge,
  Card,
  Chip,
  Empty,
  ErrorPanel,
  LoadMore,
  Loading,
  Note,
  Row,
  formatInstant,
  formatMoney,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import {
  CHARGE_STATUS_LABELS,
  CHARGE_STATUSES,
  CHARGE_TYPE_LABELS,
  labelFor,
} from '@argaman/shared-types';

import {
  ACCOUNT_OWNER_ONLY,
  balanceDisplay,
  chargePeriod,
  isAccountOwner,
  unpaidCount,
} from '@argaman/client-core';

import { nativeFonts, palette, portalProfile } from '@argaman/design-tokens';

const T = portalProfile.text;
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

  // Asked only when the answer is allowed to exist: a site employee's request
  // would spend a round trip to be refused, and the note below already says why.
  const load = useCallback(
    (cursor: string | null): Promise<SiteCharges> =>
      mayRead
        ? listSiteCharges(api, siteId, {
            cursor,
            limit: 50,
            ...(status === null ? {} : { status }),
          })
        : Promise.resolve({ items: [], outstanding_balance: '0.00', next_cursor: null }),
    [api, siteId, status, mayRead],
  );

  const state = usePagedList(load, [api, siteId, status, mayRead]);

  if (!mayRead) {
    return (
      <View style={styles.padded}>
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </View>
    );
  }

  if (state.loading) return <Loading />;

  if (state.error !== null || state.first === null) {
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

  // The balance is the site's whole position, whatever is on screen; the
  // first page carries it.
  const balance = state.first.outstanding_balance;
  const owed = unpaidCount(state.items);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Card>
        <Row
          label={balanceDisplay(balance).label}
          value={formatMoney(balanceDisplay(balance).amount)}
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

      {state.items.length === 0 ? (
        <Empty label="אין חיובים להצגה." />
      ) : (
        state.items.map((charge) => {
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

      <LoadMore state={state} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
  filters: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  meta: { fontSize: T.help, textAlign: 'right', opacity: 0.6 },
});
