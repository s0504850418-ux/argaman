import { useCallback, useEffect } from 'react';
import { useRouter } from 'expo-router';
import { AppState, ScrollView, View } from 'react-native';

import { getFinancialDashboard, getTechnicianHourCost } from '@argaman/api-client';
import type { FinancialDashboard, TechnicianHourCost } from '@argaman/api-client';
import { businessMonthBounds } from '@argaman/business-rules';
import { palette } from '@argaman/design-tokens';
import {
  Button,
  ErrorPanel,
  Loading,
  Note,
  useAsync,
  useSession,
  useUiProfile,
} from '@argaman/mobile-core';

import { CashFlowRow, HourCostRow, MoneyThisMonth, softRead } from '@/components/owner-money';
import type { SoftRead } from '@/components/owner-money';
import { OwnerOnly } from '@/components/staff-ui';

/**
 * "פירוט" — the fuller month behind the home's one "כסף החודש" row
 * (DECISIONS.md §28, amended 2026-09-29).
 *
 * The owner's home keeps only money in, money out and the difference; this
 * screen keeps everything the home's money layer used to lay out, in the
 * same components with the same wording (`owner-money.tsx`): the month's
 * three numbers — charges created, receipts, expenses, never merged — the
 * cumulative position marked as such, the cash-flow block ("תזרים", never
 * profit, §41) and the technician hour cost with the hand-entered figure
 * beside it. A screen, not a server change: the same two endpoints the home
 * reads, bounded to the month by the client.
 */
export default function MoneyMonthScreen() {
  return (
    <OwnerOnly>
      <MoneyMonth />
    </OwnerOnly>
  );
}

interface MonthDetail {
  month: { from: string; to: string };
  finance: SoftRead<FinancialDashboard>;
  hourCost: SoftRead<TechnicianHourCost>;
}

function MoneyMonth() {
  const { api, actor } = useSession();
  const profile = useUiProfile();
  const router = useRouter();
  // The header's demonstration switch changes what every read returns (§42).
  const showDemo = actor?.actor_type === 'employee' ? actor.show_demo_data : undefined;

  const load = useCallback(async (): Promise<MonthDetail> => {
    // The month turns over at midnight in Jerusalem, not in UTC.
    const month = businessMonthBounds(new Date());
    const [finance, hourCost] = await Promise.all([
      softRead(() => getFinancialDashboard(api, { from: month.from, to: month.to })),
      softRead(() => getTechnicianHourCost(api, { month: month.from.slice(0, 7) })),
    ]);
    return { month, finance, hourCost };
  }, [api]);
  const state = useAsync(load, [api, showDemo]);

  // Fresh on return to the foreground, like the home it details (§28).
  const reload = state.reload;
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') reload();
    });
    return () => {
      subscription.remove();
    };
  }, [reload]);

  if (state.loading) return <Loading label="טוען את פירוט החודש…" />;
  if (state.error !== null || state.data === null) {
    return (
      <View
        style={{
          flex: 1,
          padding: profile.space.screenPadding,
          gap: 10,
          backgroundColor: palette.base,
        }}
      >
        <ErrorPanel
          message={state.error ?? 'פירוט החודש לא נטען.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const data = state.data;
  const finance = data.finance.value;

  return (
    <ScrollView
      contentContainerStyle={{
        padding: profile.space.screenPadding,
        gap: 12,
        backgroundColor: palette.base,
        paddingBottom: 28,
      }}
    >
      {finance === null ? (
        <ErrorPanel
          message={data.finance.error ?? 'נתוני הכספים לא נטענו.'}
          onRetry={state.reload}
        />
      ) : (
        <>
          <MoneyThisMonth finance={finance} month={data.month} />
          <CashFlowRow finance={finance} month={data.month} />
        </>
      )}
      {data.hourCost.value === null ? (
        data.hourCost.error === null ? null : (
          <Note>עלות שעת הטכנאי לא נטענה. {data.hourCost.error}</Note>
        )
      ) : (
        <HourCostRow hourCost={data.hourCost.value} />
      )}
      <Button label="חזרה" tone="secondary" onPress={() => router.back()} />
    </ScrollView>
  );
}
