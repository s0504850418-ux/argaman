import { useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listOfflineReconciliation, resolveOfflineReconciliation } from '@argaman/api-client';
import type { OfflineReconciliationItem } from '@argaman/api-client';
import {
  ActionRow,
  Badge,
  BottomSheet,
  ClosedSelect,
  ErrorPanel,
  FactsCard,
  Field,
  LoadMore,
  Loading,
  Row,
  formatInstant,
  useSession,
} from '@argaman/mobile-core';
import { OFFLINE_RECONCILIATION_STATUSES } from '@argaman/shared-types';
import type { OfflineReconciliationStatus } from '@argaman/shared-types';

import { OwnerOnly } from '@/components/staff-ui';
import {
  OFFLINE_RECONCILIATION_STATUS_LABELS,
  describeOfflineItem,
  offlineItemHref,
} from '@/lib/reconciliation';
import { PAGE_LIMIT, orDash, useAction, usePagedList } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * One item of unsent offline work (round 2c item 9): what it was, when the
 * device recorded it, who handed it over — the last error as the one
 * prominent line — and the two acts: opening the screen where the change
 * can still be applied by hand, and "רישום טיפול", which records what was
 * done and closes nothing silently (the note is required by the API:
 * `RECONCILIATION_NOTE_REQUIRED`).
 *
 * The queue has no single-item read, so the screen reads the list at the
 * status the row was opened from and takes its one item; an item beyond the
 * first page is reached with "טעינת עוד".
 */
export default function StaffReconciliationItemScreen() {
  return (
    <OwnerOnly>
      <ItemDetail />
    </OwnerOnly>
  );
}

type Outcome = 'applied_manually' | 'dismissed';

/** The two existing options, in their existing wording. */
const OUTCOME_OPTIONS: readonly { value: Outcome; label: string }[] = [
  { value: 'applied_manually', label: 'בוצע ידנית במסך הרלוונטי' },
  { value: 'dismissed', label: 'לא רלוונטי עוד — נסגר ללא החלה' },
];

function isStatus(value: string | undefined): value is OfflineReconciliationStatus {
  return (
    value !== undefined && (OFFLINE_RECONCILIATION_STATUSES as readonly string[]).includes(value)
  );
}

function ItemDetail() {
  const { api } = useSession();
  const params = useLocalSearchParams<{ itemId: string; status?: string }>();
  const status: OfflineReconciliationStatus = isStatus(params.status) ? params.status : 'pending';

  const state = usePagedList(
    (cursor) => listOfflineReconciliation(api, { status, cursor, limit: PAGE_LIMIT }),
    [api, status],
  );

  // After "רישום טיפול" the item leaves the pending list, but the screen must
  // keep showing it — with its new state and the confirmation — so the
  // resolved answer the API returns takes over from the listed row.
  const [resolved, setResolved] = useState<OfflineReconciliationItem | null>(null);

  if (state.loading) return <Loading />;
  if (state.error !== null) {
    return (
      <ScrollView contentContainerStyle={styles.content}>
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      </ScrollView>
    );
  }

  const item = resolved ?? state.items.find((candidate) => candidate.id === params.itemId) ?? null;
  if (item === null) {
    return (
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.hint}>הפריט לא נמצא בין הפריטים שנטענו.</Text>
        <LoadMore state={state} />
      </ScrollView>
    );
  }

  return <ItemBody item={item} onResolved={setResolved} />;
}

function ItemBody({
  item,
  onResolved,
}: {
  item: OfflineReconciliationItem;
  onResolved: (updated: OfflineReconciliationItem) => void;
}) {
  const router = useRouter();
  const href = offlineItemHref(item);
  const [resolving, setResolving] = useState(false);
  const action = useAction();

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>{describeOfflineItem(item)}</Text>
      <Badge
        label={OFFLINE_RECONCILIATION_STATUS_LABELS[item.status]}
        tone={item.status === 'pending' ? 'inProgress' : 'done'}
      />

      <FactsCard>
        <Row label="על מה" value={describeOfflineItem(item)} />
        <Row label="של" value={orDash(item.original_employee_name)} />
        <Row label="נעשה במכשיר" value={formatInstant(item.client_timestamp)} />
        <Row label="הועבר על ידי" value={item.submitted_by_name} />
        <Row label="מתי הועבר" value={formatInstant(item.created_at)} />
      </FactsCard>

      {/* The one prominent line: what the device itself last reported. */}
      {item.last_error === null ? null : (
        <Text style={styles.errorLine}>שגיאה אחרונה במכשיר: {item.last_error}</Text>
      )}

      {item.resolution_note === null ? null : (
        <Text style={styles.hint}>תיעוד הטיפול: {item.resolution_note}</Text>
      )}
      {action.done === null ? null : <Text style={styles.done}>{action.done}</Text>}

      {href === null ? null : (
        <ActionRow
          title="מעבר למסך"
          explanation="פתיחת המסך שבו אפשר לבצע את השינוי ידנית"
          onPress={() => router.push(href)}
        />
      )}
      {item.status === 'pending' ? (
        <ActionRow
          title="רישום טיפול"
          explanation="מה נעשה בפריט, עם תיעוד חובה · הפעולה נרשמת ביומן"
          onPress={() => {
            action.clear();
            setResolving(true);
          }}
        />
      ) : null}

      <ResolveSheet
        item={item}
        visible={resolving}
        action={action}
        onClose={() => setResolving(false)}
        onResolved={(updated) => {
          setResolving(false);
          onResolved(updated);
        }}
      />
    </ScrollView>
  );
}

/**
 * Recording what was done. The note is required by the API — an item closed
 * without saying why is an item nobody can account for later — so the
 * submit waits for both the outcome and the note.
 */
function ResolveSheet({
  item,
  visible,
  action,
  onClose,
  onResolved,
}: {
  item: OfflineReconciliationItem;
  visible: boolean;
  action: ReturnType<typeof useAction>;
  onClose: () => void;
  onResolved: (updated: OfflineReconciliationItem) => void;
}) {
  const { api } = useSession();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [note, setNote] = useState('');

  const submit = () => {
    if (outcome === null) return;
    action.run(async () => {
      const updated = await resolveOfflineReconciliation(api, item.id, {
        outcome,
        note: note.trim(),
      });
      onResolved(updated);
      return 'הטיפול נרשם.';
    });
  };

  return (
    <BottomSheet
      visible={visible}
      title="רישום טיפול"
      explanation="הרישום מתעד מה נעשה בפריט; דבר אינו מוחל אוטומטית, והרישום עצמו נשמר ביומן."
      submitLabel="רישום הטיפול"
      cancelLabel="חזרה לפריט"
      busy={action.busy}
      submitDisabled={outcome === null || note.trim() === ''}
      onSubmit={submit}
      onClose={onClose}
    >
      <ClosedSelect
        label="מה נעשה"
        value={outcome}
        onChange={(next) => {
          const found = OUTCOME_OPTIONS.find((it) => it.value === next);
          if (found !== undefined) setOutcome(found.value);
        }}
        disabled={action.busy}
        options={OUTCOME_OPTIONS.map(({ value, label }) => ({ value, label }))}
      />
      <Field
        label="תיעוד (חובה)"
        value={note}
        onChangeText={setNote}
        multiline
        editable={!action.busy}
      />
      {action.error === null ? null : (
        <ErrorPanel message={action.error} reference={action.reference} />
      )}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  errorLine: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.errText,
    textAlign: 'right',
    lineHeight: 21,
  },
  done: {
    fontSize: T.body,
    fontFamily: nativeFonts.body.semibold,
    color: palette.successText,
    textAlign: 'right',
  },
});
