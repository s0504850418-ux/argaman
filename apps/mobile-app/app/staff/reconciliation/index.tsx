import { useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listOfflineReconciliation, resolveOfflineReconciliation } from '@argaman/api-client';
import type { OfflineReconciliationItem } from '@argaman/api-client';
import { Badge, Card, Chip, Field, Row, formatInstant, useSession } from '@argaman/mobile-core';
import { OFFLINE_RECONCILIATION_STATUSES } from '@argaman/shared-types';
import type { OfflineReconciliationStatus } from '@argaman/shared-types';

import { FilterRow, FormCard, OwnerOnly, PagedList } from '@/components/staff-ui';
import {
  OFFLINE_RECONCILIATION_STATUS_LABELS,
  describeOfflineItem,
  offlineItemHref,
} from '@/lib/reconciliation';
import { PAGE_LIMIT, orDash, useAction, usePagedList } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Offline work nobody could send, as the web's `/reconciliation`
 * (OFFLINE_SYNC_SPEC.md §7, DECISIONS.md section 23).
 *
 * A technician's phone held changes that never reached the server, and the
 * person they belonged to can no longer send them — the account was disabled,
 * or the phone passed to somebody else. The app handed them here instead of
 * deleting them. Nothing on this screen applies anything: the owner opens the
 * ticket or the visit, does what still makes sense there, and records here
 * what was done. Both acts are audited.
 */
type Outcome = 'applied_manually' | 'dismissed';

export default function StaffReconciliationScreen() {
  return (
    <OwnerOnly>
      <ReconciliationQueue />
    </OwnerOnly>
  );
}

function ReconciliationQueue() {
  const { api } = useSession();
  const [status, setStatus] = useState<OfflineReconciliationStatus>('pending');

  const state = usePagedList(
    (cursor) => listOfflineReconciliation(api, { status, cursor, limit: PAGE_LIMIT }),
    [api, status],
  );

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        שינויים שנשארו בטלפון של טכנאי שכבר לא יכול לשלוח אותם. הם לא הוחלו אוטומטית: יש לבדוק, לבצע
        במסך הרלוונטי אם זה עדיין נכון, ולתעד.
      </Text>

      <FilterRow>
        {OFFLINE_RECONCILIATION_STATUSES.map((value) => (
          <Chip
            key={value}
            label={OFFLINE_RECONCILIATION_STATUS_LABELS[value]}
            active={status === value}
            onPress={() => setStatus(value)}
          />
        ))}
      </FilterRow>

      <PagedList state={state} empty="אין פריטים במצב הזה." notLoaded="הפריטים לא נטענו.">
        {(items) =>
          items.map((item) => <ItemCard key={item.id} item={item} onResolved={state.reload} />)
        }
      </PagedList>
    </ScrollView>
  );
}

function ItemCard({
  item,
  onResolved,
}: {
  item: OfflineReconciliationItem;
  onResolved: () => void;
}) {
  const router = useRouter();
  const href = offlineItemHref(item);

  return (
    <Card>
      <Text style={styles.title}>{describeOfflineItem(item)}</Text>
      <Badge label={OFFLINE_RECONCILIATION_STATUS_LABELS[item.status]} />
      <Row label="של" value={orDash(item.original_employee_name)} />
      <Row label="נעשה במכשיר" value={formatInstant(item.client_timestamp)} />
      <Row label="הועבר על ידי" value={item.submitted_by_name} />
      <Row label="הועבר" value={formatInstant(item.created_at)} />
      <Row label="שגיאה אחרונה במכשיר" value={orDash(item.last_error)} />
      {item.resolution_note === null ? null : (
        <Row label="תיעוד הטיפול" value={item.resolution_note} />
      )}
      {href === null ? (
        <Row label="פתיחה" value="—" />
      ) : (
        <Chip label="מעבר למסך" active={false} role="button" onPress={() => router.push(href)} />
      )}
      {item.status === 'pending' ? <ResolveCard item={item} onResolved={onResolved} /> : null}
    </Card>
  );
}

/**
 * Recording what was done. The note is required by the API — an item closed
 * without saying why is an item nobody can account for later — so the button
 * waits for both the outcome and the note, the refusal the web gives after
 * submitting (`RECONCILIATION_NOTE_REQUIRED`).
 */
function ResolveCard({
  item,
  onResolved,
}: {
  item: OfflineReconciliationItem;
  onResolved: () => void;
}) {
  const { api } = useSession();
  const action = useAction();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [note, setNote] = useState('');

  const submit = () => {
    if (outcome === null) return;
    action.run(async () => {
      await resolveOfflineReconciliation(api, item.id, { outcome, note: note.trim() });
      onResolved();
    }, 'הטיפול נרשם.');
  };

  return (
    <FormCard
      title="רישום טיפול"
      action={action}
      submitLabel="רישום"
      onSubmit={submit}
      disabled={outcome === null || note.trim() === ''}
    >
      <Text style={styles.fieldLabel}>מה נעשה</Text>
      <FilterRow>
        <Chip
          label="בוצע ידנית במסך הרלוונטי"
          active={outcome === 'applied_manually'}
          disabled={action.busy}
          onPress={() => setOutcome('applied_manually')}
        />
        <Chip
          label="לא רלוונטי עוד — נסגר ללא החלה"
          active={outcome === 'dismissed'}
          disabled={action.busy}
          onPress={() => setOutcome('dismissed')}
        />
      </FilterRow>
      <Field
        label="תיעוד (חובה)"
        value={note}
        onChangeText={setNote}
        multiline
        editable={!action.busy}
      />
    </FormCard>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  fieldLabel: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
});
