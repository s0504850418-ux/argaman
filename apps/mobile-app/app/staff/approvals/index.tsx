import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listOverages } from '@argaman/api-client';
import {
  Badge,
  Card,
  Chip,
  PagedList,
  Row,
  formatInstant,
  formatMinutes,
  formatMoney,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { OVERAGE_STATUSES, OVERAGE_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { OverageStatus } from '@argaman/shared-types';

import { FilterRow, OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT, orDash, siteNameFrom, useSites } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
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
    (cursor: string | null) =>
      listOverages(api, {
        cursor,
        limit: PAGE_LIMIT,
        ...(filter.kind === 'pending' ? { pending_only: true as const } : {}),
        ...(filter.kind === 'status' ? { status: filter.status } : {}),
      }),
    [api, filter],
  );
  const state = usePagedList(load, [api, filter]);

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

      <PagedList
        state={state}
        empty="אין חריגות שעונות על הסינון הזה."
        notLoaded="החריגות לא נטענו."
      >
        {(overages) =>
          overages.map((overage) => (
            <Card key={overage.id} onPress={() => router.push(`/staff/approvals/${overage.id}`)}>
              <Text style={styles.title}>{siteNameFrom(sites.data, overage.site_id)}</Text>
              <Row label="זמן נוסף" value={formatMinutes(overage.estimated_extra_minutes)} />
              <Row label="עלות מוערכת" value={formatMoney(overage.estimated_extra_cost)} />
              <Row
                label="אושר על ידי"
                value={
                  (overage.decided_by_name ?? null) === null
                    ? '—'
                    : `${overage.decided_by_name ?? ''}${overage.decided_by_customer === true ? ' (הלקוח, בפורטל)' : ''}${(overage.management_reviewed_by_name ?? null) === null ? '' : ` · נבדק: ${overage.management_reviewed_by_name ?? ''}`}`
                }
              />
              <Row label="הסיבה" value={orDash(overage.reason)} />
              <Row label="דווחה" value={formatInstant(overage.created_at)} />
              {overage.tolerance_applied ? <Badge label="בתוך הסבילות" /> : null}
              {overage.emergency_proceed ? <Badge label="המשך חירום" /> : null}
              <Badge label={labelFor(OVERAGE_STATUS_LABELS, overage.status)} />
            </Card>
          ))
        }
      </PagedList>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
