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
  PagedList,
  Row,
  formatInstant,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import {
  SOS_STATUSES,
  SOS_STATUS_LABELS,
  SOS_TEST_CALL_LABEL,
  isSosClosed,
  labelFor,
} from '@argaman/shared-types';
import type { SosStatus } from '@argaman/shared-types';

import { FilterRow, OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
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
  | { kind: 'decision' }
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
    (cursor: string | null) =>
      listSos(api, {
        cursor,
        limit: PAGE_LIMIT,
        ...(filter.kind === 'open' ? { open_only: true as const } : {}),
        ...(filter.kind === 'unassigned' ? { unassigned: true as const } : {}),
        ...(filter.kind === 'decision' ? { awaiting_billing_decision: true as const } : {}),
        ...(filter.kind === 'status' ? { status: filter.status } : {}),
      }),
    [api, filter],
  );
  const state = usePagedList(load, [api, filter]);

  const now = Date.now();
  const isLate = (call: SosSummary): boolean =>
    !isSosClosed(call.status) && new Date(call.arrival_target_at).getTime() < now;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        יעד ההגעה הוא שלוש שעות מתחילת ההתחייבות: מרגע הפתיחה בשעות השירות של הסניף, ומחוץ להן —
        מפתיחת חלון השירות הבא. קריאה מסניף שעדיין לא היה בו ביקור נפתחת בלי טכנאי — פתחו אותה
        ושייכו מי יוצא.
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
        <Chip
          label="ממתינות להחלטת הנהלה"
          active={filter.kind === 'decision'}
          onPress={() => setFilter({ kind: 'decision' })}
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

      <PagedList
        state={state}
        empty="אין קריאות חירום שעונות על הסינון הזה."
        notLoaded="קריאות החירום לא נטענו."
      >
        {(calls) =>
          calls.map((call) => (
            <Card key={call.id} onPress={() => router.push(`/staff/sos/${call.id}`)}>
              <Text style={styles.title}>{call.site_name}</Text>
              {call.test_mode === true ? <Badge label={SOS_TEST_CALL_LABEL} /> : null}
              <Row label="נפתחה" value={formatInstant(call.requested_at)} />
              <Row label="יעד הגעה" value={formatInstant(call.arrival_target_at)} />
              <Row label="הגעה בפועל" value={formatInstant(call.technician_arrived_at)} />
              <Row
                label="שויכה ל"
                value={call.assigned_employee_id === null ? 'ממתינה לשיוך' : 'שויכה'}
              />
              {isLate(call) ? <Badge label="חלף היעד" /> : null}
              {call.compensation_due ? <Badge label="הגעה באיחור — לידיעת ההנהלה" /> : null}
              {!isSosClosed(call.status) && (call.manual_handling_required_at ?? null) !== null ? (
                <Badge label="דורשת טיפול ידני" />
              ) : null}
              <Badge label={labelFor(SOS_STATUS_LABELS, call.status)} />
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
