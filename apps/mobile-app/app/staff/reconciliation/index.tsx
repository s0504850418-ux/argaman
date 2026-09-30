import { useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listOfflineReconciliation } from '@argaman/api-client';
import {
  ClosedSelect,
  FilterButton,
  FilterSheet,
  ListRow,
  formatInstant,
  useSession,
} from '@argaman/mobile-core';
import { OFFLINE_RECONCILIATION_STATUSES } from '@argaman/shared-types';
import type { OfflineReconciliationStatus } from '@argaman/shared-types';

import { OwnerOnly, PagedList } from '@/components/staff-ui';
import { OFFLINE_RECONCILIATION_STATUS_LABELS, describeOfflineItem } from '@/lib/reconciliation';
import { PAGE_LIMIT, orDash, usePagedList } from '@/lib/staff';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Offline work nobody could send, as the web's `/reconciliation`
 * (OFFLINE_SYNC_SPEC.md §7, DECISIONS.md section 23; compacted round 2c
 * item 9).
 *
 * A technician's phone held changes that never reached the server, and the
 * person they belonged to can no longer send them — the account was
 * disabled, or the phone passed to somebody else. The app handed them here
 * instead of deleting them. Nothing on this screen applies anything: each
 * row is one stuck item — what it was, whose it was, when it was done on
 * the device — and pressing it opens the item's own screen, where the
 * error, the way to the relevant record and "רישום טיפול" live. Both acts
 * are audited. Queue, order and conflict logic are untouched.
 */
export default function StaffReconciliationScreen() {
  return (
    <OwnerOnly>
      <ReconciliationQueue />
    </OwnerOnly>
  );
}

function isStatus(value: string): value is OfflineReconciliationStatus {
  return (OFFLINE_RECONCILIATION_STATUSES as readonly string[]).includes(value);
}

function ReconciliationQueue() {
  const { api } = useSession();
  const router = useRouter();
  const [status, setStatus] = useState<OfflineReconciliationStatus>('pending');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [draft, setDraft] = useState<string>('pending');

  const state = usePagedList(
    (cursor) => listOfflineReconciliation(api, { status, cursor, limit: PAGE_LIMIT }),
    [api, status],
  );

  const filters = status === 'pending' ? 0 : 1;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        שינויים שנשארו בטלפון של טכנאי שכבר לא יכול לשלוח אותם. הם לא הוחלו אוטומטית: יש לבדוק, לבצע
        במסך הרלוונטי אם זה עדיין נכון, ולתעד.
      </Text>

      <FilterButton
        activeCount={filters}
        onPress={() => {
          setDraft(status);
          setSheetOpen(true);
        }}
      />
      <FilterSheet
        visible={sheetOpen}
        activeCount={filters}
        onApply={() => {
          if (isStatus(draft)) setStatus(draft);
          setSheetOpen(false);
        }}
        onClear={() => {
          setDraft('pending');
          setStatus('pending');
          setSheetOpen(false);
        }}
        onClose={() => setSheetOpen(false)}
      >
        <ClosedSelect
          label="מצב הטיפול"
          value={draft}
          onChange={setDraft}
          options={OFFLINE_RECONCILIATION_STATUSES.map((value) => ({
            value,
            label: OFFLINE_RECONCILIATION_STATUS_LABELS[value],
          }))}
        />
      </FilterSheet>

      <PagedList state={state} empty="אין פריטים במצב הזה." notLoaded="הפריטים לא נטענו.">
        {(items) =>
          items.map((item) => (
            <ListRow
              key={item.id}
              title={describeOfflineItem(item)}
              badge={OFFLINE_RECONCILIATION_STATUS_LABELS[item.status]}
              badgeTone={item.status === 'pending' ? 'inProgress' : 'done'}
              contextLines={2}
              line2={`של ${orDash(item.original_employee_name)} · נעשה במכשיר ${formatInstant(item.client_timestamp)}`}
              onPress={() => router.push(`/staff/reconciliation/${item.id}?status=${item.status}`)}
            />
          ))
        }
      </PagedList>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
