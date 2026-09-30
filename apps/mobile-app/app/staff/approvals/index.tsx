import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listOverages } from '@argaman/api-client';
import {
  Chip,
  ClosedSelect,
  FilterButton,
  FilterSheet,
  ListRow,
  PagedList,
  formatMinutes,
  formatMoney,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import { OVERAGE_STATUSES, OVERAGE_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { OverageStatus } from '@argaman/shared-types';
import type { ChipTone } from '@argaman/design-tokens';

import { OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT, siteNameFrom, useSites } from '@/lib/staff';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The overage queue, in compact rows (round 2c principle 8): whose work, what
 * was asked, and where the request stands. Two quick tabs — the ones still
 * waiting, or everything — and one status filter. The cost is the
 * technician's estimate and is never recomputed; the details wait on the
 * request's own screen.
 */
type Tab = 'pending' | 'all';

function isOverageStatus(value: string): value is OverageStatus {
  return (OVERAGE_STATUSES as readonly string[]).includes(value);
}

const STATUS_TONE: Readonly<Record<OverageStatus, ChipTone>> = {
  pending_customer_approval: 'inProgress',
  pending_manual_approval: 'inProgress',
  approved: 'done',
  rejected: 'cancelled',
  management_reviewed: 'done',
};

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
  const [tab, setTab] = useState<Tab>('pending');
  const [draftStatus, setDraftStatus] = useState('');
  const [appliedStatus, setAppliedStatus] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const sites = useSites(api);

  const load = useCallback(
    (cursor: string | null) =>
      listOverages(api, {
        cursor,
        limit: PAGE_LIMIT,
        // A chosen status narrows exactly to it; otherwise the tab decides.
        ...(isOverageStatus(appliedStatus)
          ? { status: appliedStatus }
          : tab === 'pending'
            ? { pending_only: true as const }
            : {}),
      }),
    [api, appliedStatus, tab],
  );
  const state = usePagedList(load, [api, appliedStatus, tab]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        חריגה אינה הופכת לחיוב מעצמה: היא זקוקה להחלטת לקוח ולסקירת הנהלה.
      </Text>

      <View style={styles.topRow}>
        <View style={styles.tabs}>
          <Chip label="ממתינות" active={tab === 'pending'} onPress={() => setTab('pending')} />
          <Chip label="הכול" active={tab === 'all'} onPress={() => setTab('all')} />
        </View>
        <FilterButton
          activeCount={appliedStatus === '' ? 0 : 1}
          onPress={() => setSheetOpen(true)}
        />
      </View>

      <FilterSheet
        visible={sheetOpen}
        activeCount={appliedStatus === '' ? 0 : 1}
        onApply={() => {
          setAppliedStatus(draftStatus);
          setSheetOpen(false);
        }}
        onClear={() => {
          setDraftStatus('');
          setAppliedStatus('');
          setSheetOpen(false);
        }}
        onClose={() => setSheetOpen(false)}
      >
        <ClosedSelect
          label="סטטוס"
          options={[
            { value: '', label: 'לפי הלשונית' },
            ...OVERAGE_STATUSES.map((value) => ({
              value,
              label: OVERAGE_STATUS_LABELS[value],
            })),
          ]}
          value={draftStatus}
          onChange={setDraftStatus}
          placeholder="לפי הלשונית"
        />
      </FilterSheet>

      <PagedList
        state={state}
        empty="אין חריגות שעונות על הסינון הזה."
        notLoaded="החריגות לא נטענו."
      >
        {(overages) =>
          overages.map((overage) => (
            <ListRow
              key={overage.id}
              title={siteNameFrom(sites.data, overage.site_id)}
              badge={labelFor(OVERAGE_STATUS_LABELS, overage.status)}
              badgeTone={STATUS_TONE[overage.status]}
              line2={`${formatMinutes(overage.estimated_extra_minutes)} · ${formatMoney(overage.estimated_extra_cost)}`}
              onPress={() => router.push(`/staff/approvals/${overage.id}`)}
            />
          ))
        }
      </PagedList>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  topRow: {
    flexDirection: 'row-reverse',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  tabs: { flexDirection: 'row-reverse', gap: 8 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
