import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listSos } from '@argaman/api-client';
import type { SosSummary } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  Chip,
  Empty,
  ErrorPanel,
  Loading,
  Note,
  Row,
  formatInstant,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { SOS_STATUSES, SOS_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { SosStatus } from '@argaman/shared-types';

import { FilterRow, OwnerOnly } from '@/components/staff-ui';

/**
 * The emergency board.
 *
 * The clock matters more than anything else here: an SOS carries a
 * three-hour arrival commitment, and a call whose target has passed is the
 * reason somebody is reading this. Lateness is a badge on the row, and the
 * board opens on the calls that are still open. No price appears anywhere.
 */
type Filter =
  | { kind: 'all' }
  | { kind: 'open' }
  | { kind: 'unassigned' }
  | { kind: 'status'; status: SosStatus };

export default function StaffSosScreen() {
  return (
    <OwnerOnly>
      <SosBoard />
    </OwnerOnly>
  );
}

function SosBoard() {
  const { api } = useSession();
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>({ kind: 'open' });

  const load = useCallback(
    () =>
      listSos(api, {
        limit: 100,
        ...(filter.kind === 'open' ? { open_only: true as const } : {}),
        ...(filter.kind === 'unassigned' ? { unassigned: true as const } : {}),
        ...(filter.kind === 'status' ? { status: filter.status } : {}),
      }),
    [api, filter],
  );
  const state = useAsync(load, [api, filter]);

  const now = Date.now();
  const isLate = (call: SosSummary): boolean =>
    call.status !== 'resolved' && new Date(call.arrival_target_at).getTime() < now;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        יעד ההגעה הוא שלוש שעות מפתיחת הקריאה. קריאה מאתר שטרם היה בו ביקור נפתחת ללא טכנאי וממתינה
        לשיוך — המערכת אינה מנחשת מי יוצא.
      </Text>

      <Button
        label="פתיחת קריאת חירום"
        tone="danger"
        onPress={() => router.push('/staff/sos/new')}
      />

      <FilterRow>
        <Chip
          label="הכול"
          active={filter.kind === 'all'}
          onPress={() => setFilter({ kind: 'all' })}
        />
        <Chip
          label="פתוחות"
          active={filter.kind === 'open'}
          onPress={() => setFilter({ kind: 'open' })}
        />
        <Chip
          label="ממתינות לשיוך"
          active={filter.kind === 'unassigned'}
          onPress={() => setFilter({ kind: 'unassigned' })}
        />
        {SOS_STATUSES.map((value) => (
          <Chip
            key={value}
            label={SOS_STATUS_LABELS[value]}
            active={filter.kind === 'status' && filter.status === value}
            onPress={() => setFilter({ kind: 'status', status: value })}
          />
        ))}
      </FilterRow>

      {state.loading ? (
        <Loading />
      ) : state.error !== null || state.data === null ? (
        <ErrorPanel
          message={state.error ?? 'קריאות החירום לא נטענו.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      ) : state.data.items.length === 0 ? (
        <Empty label="אין קריאות חירום שעונות על הסינון הזה." />
      ) : (
        <>
          {state.data.items.map((call) => (
            <Card key={call.id} onPress={() => router.push(`/staff/sos/${call.id}`)}>
              <Text style={styles.title}>{call.site_name}</Text>
              <Row label="נפתחה" value={formatInstant(call.requested_at)} />
              <Row label="יעד הגעה" value={formatInstant(call.arrival_target_at)} />
              <Row label="הגעה בפועל" value={formatInstant(call.technician_arrived_at)} />
              <Row
                label="שויכה ל"
                value={call.assigned_employee_id === null ? 'ממתינה לשיוך' : 'שויכה'}
              />
              {isLate(call) ? <Badge label="חלף היעד" /> : null}
              {call.compensation_due ? <Badge label="מזכה בפיצוי" /> : null}
              <Badge label={labelFor(SOS_STATUS_LABELS, call.status)} />
            </Card>
          ))}
          {state.data.meta.next_cursor == null ? null : <Note>מוצגות 100 הקריאות האחרונות.</Note>}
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
