import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listOverages } from '@argaman/api-client';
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
  formatMinutes,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { OVERAGE_STATUSES, OVERAGE_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { OverageStatus } from '@argaman/shared-types';

import { FilterRow, OwnerOnly } from '@/components/staff-ui';
import { orDash, siteNameFrom, useSites } from '@/lib/staff';

/**
 * The overage queue: extra time on a job, and who has agreed to pay for it.
 *
 * The cost is the technician's estimate and is never recomputed. No hourly
 * rate exists anywhere in the schema, and the figure the customer approved is
 * the figure that appears everywhere afterwards.
 */
type Filter = { kind: 'all' } | { kind: 'pending' } | { kind: 'status'; status: OverageStatus };

export default function StaffApprovalsScreen() {
  return (
    <OwnerOnly>
      <ApprovalsQueue />
    </OwnerOnly>
  );
}

function ApprovalsQueue() {
  const { api } = useSession();
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>({ kind: 'pending' });
  const sites = useSites(api);

  const load = useCallback(
    () =>
      listOverages(api, {
        limit: 100,
        ...(filter.kind === 'pending' ? { pending_only: true as const } : {}),
        ...(filter.kind === 'status' ? { status: filter.status } : {}),
      }),
    [api, filter],
  );
  const state = useAsync(load, [api, filter]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        חריגה אינה הופכת לחיוב מעצמה: היא זקוקה להחלטת לקוח ולסקירת הנהלה.
      </Text>

      <FilterRow>
        <Chip
          label="הכול"
          active={filter.kind === 'all'}
          onPress={() => setFilter({ kind: 'all' })}
        />
        <Chip
          label="ממתינות"
          active={filter.kind === 'pending'}
          onPress={() => setFilter({ kind: 'pending' })}
        />
        {OVERAGE_STATUSES.map((value) => (
          <Chip
            key={value}
            label={OVERAGE_STATUS_LABELS[value]}
            active={filter.kind === 'status' && filter.status === value}
            onPress={() => setFilter({ kind: 'status', status: value })}
          />
        ))}
      </FilterRow>

      {state.loading ? (
        <Loading />
      ) : state.error !== null || state.data === null ? (
        <ErrorPanel
          message={state.error ?? 'החריגות לא נטענו.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      ) : state.data.items.length === 0 ? (
        <Empty label="אין חריגות שעונות על הסינון הזה." />
      ) : (
        <>
          {state.data.items.map((overage) => (
            <Card key={overage.id} onPress={() => router.push(`/staff/approvals/${overage.id}`)}>
              <Text style={styles.title}>{siteNameFrom(sites.data, overage.site_id)}</Text>
              <Row label="זמן נוסף" value={formatMinutes(overage.estimated_extra_minutes)} />
              <Row label="עלות מוערכת" value={formatMoney(overage.estimated_extra_cost)} />
              <Row label="הסיבה" value={orDash(overage.reason)} />
              <Row label="דווחה" value={formatInstant(overage.created_at)} />
              {overage.tolerance_applied ? <Badge label="בתוך הסבילות" /> : null}
              {overage.emergency_proceed ? <Badge label="המשך חירום" /> : null}
              <Badge label={labelFor(OVERAGE_STATUS_LABELS, overage.status)} />
            </Card>
          ))}
          {state.data.meta.next_cursor == null ? null : <Note>מוצגות 100 החריגות האחרונות.</Note>}
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb', paddingBottom: 32 },
  title: { fontSize: 16, fontWeight: '600', textAlign: 'right' },
  hint: { fontSize: 13, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
