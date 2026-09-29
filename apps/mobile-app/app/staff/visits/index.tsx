import { useCallback, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ScrollView, StyleSheet } from 'react-native';

import { generateVisits, listVisits } from '@argaman/api-client';
import type { VisitSummary } from '@argaman/api-client';
import { addDaysToIsoDate, businessDate, isValidIsoDate } from '@argaman/business-rules';
import {
  Button,
  Chip,
  DateField,
  Empty,
  ErrorPanel,
  ListRow,
  Loading,
  formatIsoDateLong,
  formatLocalTime,
  formatMinutes,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { VISIT_STATUSES, VISIT_STATUS_LABELS, labelFor } from '@argaman/shared-types';
import type { VisitStatus } from '@argaman/shared-types';

import { FilterRow, FormCard, OwnerOnly, Picker } from '@/components/staff-ui';
import { PAGE_LIMIT, siteLabel, useAction, useSites } from '@/lib/staff';

import { palette } from '@argaman/design-tokens';

/**
 * The visit board: a window of days, the work in each, and the job that
 * keeps the window full.
 *
 * Two weeks is the default because that is the horizon the office works to.
 * `GET /visits` returns everything inside the window in one response, so there
 * is no paging here. Generating visits is safe to run twice: a second run
 * creates nothing and says so.
 */
const DEFAULT_WINDOW_DAYS = 13;

export default function StaffVisitsScreen() {
  return (
    <OwnerOnly>
      <VisitsBoard />
    </OwnerOnly>
  );
}

function VisitsBoard() {
  const { api } = useSession();
  const router = useRouter();
  const params = useLocalSearchParams<{ site_id?: string; status?: string }>();
  const today = businessDate(new Date());

  const [from, setFrom] = useState<string>(today);
  const [to, setTo] = useState<string>(addDaysToIsoDate(today, DEFAULT_WINDOW_DAYS));
  // The home's "טכנאים בשטח עכשיו" opens the board already narrowed to the
  // visits in progress (§28, amended 2026-09-29); the chips clear it as ever.
  const [status, setStatus] = useState<VisitStatus | null>(
    (VISIT_STATUSES as readonly string[]).includes(params.status ?? '')
      ? (params.status as VisitStatus)
      : null,
  );
  const [siteId, setSiteId] = useState<string | null>(
    params.site_id === undefined || params.site_id === '' ? null : params.site_id,
  );
  const [generateSite, setGenerateSite] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const generate = useAction();

  const windowValid = isValidIsoDate(from) && isValidIsoDate(to);
  const sites = useSites(api);

  const load = useCallback(async () => {
    if (!windowValid) return { items: [] as VisitSummary[], meta: { request_id: '' } };
    return listVisits(api, {
      from,
      to,
      status: status ?? undefined,
      site_id: siteId ?? undefined,
      limit: PAGE_LIMIT,
    });
  }, [api, from, to, status, siteId, windowValid]);
  const state = useAsync(load, [api, from, to, status, siteId, windowValid]);

  const ordered = [...(state.data?.items ?? [])].sort((left, right) => {
    const byDate = left.scheduled_date.localeCompare(right.scheduled_date);
    return byDate !== 0
      ? byDate
      : left.scheduled_start_time.localeCompare(right.scheduled_start_time);
  });

  const runGeneration = () => {
    generate.run(async () => {
      const result = await generateVisits(api, { site_id: generateSite });
      state.reload();
      return `יצירת הביקורים הסתיימה. נוצרו ${String(result.visits_created)} ביקורים ב-${String(result.sites)} סניפים.`;
    });
  };

  const siteOptions = (sites.data ?? []).map((site) => ({
    value: site.id,
    label: siteLabel(site),
  }));

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {/* Opens at the top of the screen (owner instruction, part F); the result stays in it. */}
      <Button
        label={generating ? 'סגירה' : 'יצירת ביקורים'}
        tone={generating ? 'secondary' : 'primary'}
        onPress={() => setGenerating((value) => !value)}
      />
      {generating ? (
        <GenerationCard
          action={generate}
          siteOptions={siteOptions}
          site={generateSite}
          onSite={setGenerateSite}
          onRun={runGeneration}
        />
      ) : null}

      {/* Picked from the calendar, never typed (owner instruction, round 2a item 5,
          2026-09-29): the window is always a valid pair of dates, so the old
          "write it as YYYY-MM-DD" note has nothing left to explain. */}
      <DateField label="מתאריך" value={from} onChange={setFrom} />
      <DateField label="עד תאריך" value={to} onChange={setTo} />

      <FilterRow>
        <Chip label="הכול" active={status === null} onPress={() => setStatus(null)} />
        {VISIT_STATUSES.map((value) => (
          <Chip
            key={value}
            label={VISIT_STATUS_LABELS[value]}
            active={status === value}
            onPress={() => setStatus(value)}
          />
        ))}
      </FilterRow>

      <Picker
        label="סניף"
        emptyLabel="כל הסניפים"
        options={siteOptions}
        value={siteId}
        onChange={setSiteId}
      />

      {state.loading ? (
        <Loading />
      ) : state.error !== null ? (
        <ErrorPanel message={state.error} reference={state.errorReference} onRetry={state.reload} />
      ) : ordered.length === 0 ? (
        <Empty label="אין ביקורים בטווח התאריכים הזה." />
      ) : (
        /* The fixed three-line row (round 2b item 10ה): the site and its
           state, when and how long, and where. The details wait on the
           visit screen. */
        ordered.map((visit) => (
          <ListRow
            key={visit.id}
            title={visit.site_name}
            badge={labelFor(VISIT_STATUS_LABELS, visit.status)}
            line2={`${formatIsoDateLong(visit.scheduled_date)} · ${formatLocalTime(visit.scheduled_start_time)} · ${formatMinutes(visit.planned_duration_minutes)}`}
            line3={visit.site_address}
            onPress={() => router.push(`/staff/visits/${visit.id}`)}
          />
        ))
      )}
    </ScrollView>
  );
}

function GenerationCard({
  action,
  siteOptions,
  site,
  onSite,
  onRun,
}: {
  action: ReturnType<typeof useAction>;
  siteOptions: { value: string; label: string }[];
  site: string | null;
  onSite: (next: string | null) => void;
  onRun: () => void;
}) {
  return (
    <FormCard
      title="יצירת ביקורים קדימה"
      description="הביקורים נוצרים חצי שנה קדימה מהתבניות של כל מסלול בתוקף. אפשר להריץ שוב בכל עת: הרצה חוזרת אינה יוצרת כפילות ומדווחת אפס."
      action={action}
      submitLabel="יצירת ביקורים"
      onSubmit={onRun}
    >
      <Picker
        label="סניף"
        emptyLabel="כל הסניפים"
        options={siteOptions}
        value={site}
        onChange={onSite}
        disabled={action.busy}
      />
    </FormCard>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
});
