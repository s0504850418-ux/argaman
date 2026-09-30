import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, View } from 'react-native';

import { listSiteCharges } from '@argaman/api-client';
import type { SiteCharges } from '@argaman/api-client';
import type { ChargeStatus } from '@argaman/shared-types';
import {
  Card,
  ClosedSelect,
  Empty,
  ErrorPanel,
  FilterButton,
  FilterSheet,
  ListRow,
  LoadMore,
  Loading,
  Note,
  Row,
  formatIsoDate,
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

import { palette } from '@argaman/design-tokens';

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
  const [filtering, setFiltering] = useState(false);
  // The sheet edits a draft; only "הצגת התוצאות" commits it.
  const [statusDraft, setStatusDraft] = useState<ChargeStatus | null>(null);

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

      {/* One filter button with its count (round 2c principle 6): the status
          is a closed choice, not an open row of chips. */}
      <FilterButton
        activeCount={status === null ? 0 : 1}
        onPress={() => {
          setStatusDraft(status);
          setFiltering(true);
        }}
      />

      {state.items.length === 0 ? (
        <Empty label="אין חיובים להצגה." />
      ) : (
        state.items.map((charge) => {
          const period = chargePeriod(charge);
          return (
            <ListRow
              key={charge.id}
              title={labelFor(CHARGE_TYPE_LABELS, charge.charge_type)}
              badge={labelFor(CHARGE_STATUS_LABELS, charge.status)}
              // The due date alone — the customer is never tagged late here
              // (owner ruling, round 2d part 3, item ד).
              line2={`${formatMoney(charge.total)} כולל מע״מ${
                charge.due_date == null ? '' : ` · לתשלום עד ${formatIsoDate(charge.due_date)}`
              }`}
              {...(period === null ? {} : { line3: period })}
              onPress={() => router.push(`/portal/finance/${siteId}/${charge.id}`)}
            />
          );
        })
      )}

      <LoadMore state={state} />

      <FilterSheet
        visible={filtering}
        activeCount={statusDraft === null ? 0 : 1}
        onApply={() => {
          setStatus(statusDraft);
          setFiltering(false);
        }}
        onClear={() => {
          setStatusDraft(null);
        }}
        onClose={() => {
          setFiltering(false);
        }}
      >
        <ClosedSelect
          label="מצב החיוב"
          value={statusDraft}
          onChange={(next) => {
            setStatusDraft(next as ChargeStatus);
          }}
          options={CHARGE_STATUSES.map((value) => ({
            value,
            label: CHARGE_STATUS_LABELS[value],
          }))}
          placeholder="כל המצבים"
        />
      </FilterSheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base },
  padded: { flex: 1, padding: 16 },
});
