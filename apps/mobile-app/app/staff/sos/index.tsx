import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { listSos } from '@argaman/api-client';
import type { ListSosParams, SosSummary } from '@argaman/api-client';
import { businessSiteTitle } from '@argaman/client-core';
import {
  Button,
  Chip,
  ClosedSelect,
  FilterButton,
  FilterSheet,
  ListRow,
  PagedList,
  formatInstantTime,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';
import {
  SOS_STATUS_LABELS,
  SOS_TEST_CALL_LABEL,
  hebrewCount,
  isSosClosed,
  labelFor,
} from '@argaman/shared-types';
import type { ChipTone } from '@argaman/design-tokens';

import { OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT, useSites } from '@/lib/staff';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The emergency board (round 2c): the calls that need a person first, in
 * compact rows — the business and branch, where the call stands against its
 * three-hour target, and who holds it. Two quick tabs (open / everything)
 * and one status filter composed from the list parameters the server already
 * has; no new filter was invented.
 */
type Tab = 'open' | 'all';

/**
 * The one status choice of the filter sheet. Each value maps to existing
 * list parameters — a status, or one of the server's boolean queues.
 */
const STATUS_CHOICES: readonly { value: string; label: string; params: ListSosParams }[] = [
  { value: 'open', label: SOS_STATUS_LABELS.open, params: { status: 'open' } },
  { value: 'unassigned', label: 'ממתינה לשיוך', params: { unassigned: true } },
  {
    value: 'decision',
    label: 'ממתינה להחלטת הנהלה',
    params: { awaiting_billing_decision: true },
  },
  { value: 'claimed', label: SOS_STATUS_LABELS.claimed, params: { status: 'claimed' } },
  { value: 'en_route', label: SOS_STATUS_LABELS.en_route, params: { status: 'en_route' } },
  { value: 'escalated', label: SOS_STATUS_LABELS.escalated, params: { status: 'escalated' } },
  { value: 'resolved', label: SOS_STATUS_LABELS.resolved, params: { status: 'resolved' } },
  {
    value: 'closed_without_service',
    label: SOS_STATUS_LABELS.closed_without_service,
    params: { status: 'closed_without_service' },
  },
];

export default function StaffSosScreen() {
  return (
    <OwnerOnly>
      <SosBoard />
    </OwnerOnly>
  );
}

/** What needs a person first: manual handling, then a missed target, then the open clock. */
function attentionRank(call: SosSummary, now: number): number {
  const closed = isSosClosed(call.status);
  if (!closed && (call.manual_handling_required_at ?? null) !== null) return 0;
  if (!closed && new Date(call.arrival_target_at).getTime() < now) return 1;
  if (!closed) return 2;
  return 3;
}

function SosBoard() {
  const { api } = useSession();
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('open');
  const [draftStatus, setDraftStatus] = useState('');
  const [appliedStatus, setAppliedStatus] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const sites = useSites(api);

  const load = useCallback(
    (cursor: string | null) => {
      // A chosen status narrows exactly to it; otherwise the tab decides.
      const chosen = STATUS_CHOICES.find((choice) => choice.value === appliedStatus);
      const params: ListSosParams =
        chosen !== undefined ? chosen.params : tab === 'open' ? { open_only: true } : {};
      return listSos(api, { cursor, limit: PAGE_LIMIT, ...params });
    },
    [api, appliedStatus, tab],
  );
  const state = usePagedList(load, [api, appliedStatus, tab]);

  const now = Date.now();

  const businessTitle = (call: SosSummary): string => {
    const site = (sites.data ?? []).find((candidate) => candidate.id === call.site_id);
    const title =
      site === undefined ? call.site_name : businessSiteTitle(site.customer_name, site.name);
    return call.test_mode === true ? `${title} · ${SOS_TEST_CALL_LABEL}` : title;
  };

  /** The badge: the most pressing truth about the call, once. */
  const badgeFor = (call: SosSummary): { label: string; tone: ChipTone } => {
    if (!isSosClosed(call.status) && (call.manual_handling_required_at ?? null) !== null) {
      return { label: 'דורשת טיפול ידני', tone: 'sos' };
    }
    if (!isSosClosed(call.status) && new Date(call.arrival_target_at).getTime() < now) {
      const hours = Math.floor((now - new Date(call.arrival_target_at).getTime()) / 3600000);
      return {
        label: hours < 1 ? 'חלף היעד' : `חלף היעד ב-${hebrewCount(hours, 'שעה אחת', 'שעות')}`,
        tone: 'sos',
      };
    }
    return {
      label: labelFor(SOS_STATUS_LABELS, call.status),
      tone:
        call.status === 'resolved' ? 'done' : isSosClosed(call.status) ? 'cancelled' : 'inProgress',
    };
  };

  /** The second line: the clock while it runs, the status once the badge took it over. */
  const line2For = (call: SosSummary): string | null => {
    if (isSosClosed(call.status)) {
      return call.compensation_due ? 'הגעה באיחור — לידיעת ההנהלה' : null;
    }
    if ((call.manual_handling_required_at ?? null) !== null) {
      return labelFor(SOS_STATUS_LABELS, call.status);
    }
    if (new Date(call.arrival_target_at).getTime() < now) {
      return labelFor(SOS_STATUS_LABELS, call.status);
    }
    return `צפוי להגיע ב-${formatInstantTime(call.arrival_target_at)}`;
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        יעד ההגעה הוא שלוש שעות מתחילת ההתחייבות; קריאה בלי טכנאי ממתינה לשיוך ידני.
      </Text>

      <Button
        label="פתיחת קריאת חירום"
        tone="danger"
        onPress={() => router.push('/staff/sos/new')}
      />

      <View style={styles.topRow}>
        <View style={styles.tabs}>
          <Chip label="פתוחות" active={tab === 'open'} onPress={() => setTab('open')} />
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
            ...STATUS_CHOICES.map((choice) => ({ value: choice.value, label: choice.label })),
          ]}
          value={draftStatus}
          onChange={setDraftStatus}
          placeholder="לפי הלשונית"
        />
      </FilterSheet>

      <PagedList
        state={state}
        empty="אין קריאות חירום שעונות על הסינון הזה."
        notLoaded="קריאות החירום לא נטענו."
      >
        {(calls) =>
          [...calls]
            .sort((left, right) => {
              const byAttention = attentionRank(left, now) - attentionRank(right, now);
              if (byAttention !== 0) return byAttention;
              return isSosClosed(left.status)
                ? right.requested_at.localeCompare(left.requested_at)
                : left.arrival_target_at.localeCompare(right.arrival_target_at);
            })
            .map((call) => {
              const badge = badgeFor(call);
              const line2 = line2For(call);
              return (
                <ListRow
                  key={call.id}
                  title={businessTitle(call)}
                  badge={badge.label}
                  badgeTone={badge.tone}
                  {...(line2 === null ? {} : { line2 })}
                  line3={
                    call.assigned_employee_name ??
                    (call.assigned_employee_id === null ? 'לא שויכה' : 'שויכה')
                  }
                  onPress={() => router.push(`/staff/sos/${call.id}`)}
                />
              );
            })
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
