import { useCallback } from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { getSitePlan } from '@argaman/api-client';
import {
  Badge,
  Card,
  ErrorPanel,
  Loading,
  Note,
  Row,
  SectionTitle,
  formatIsoDate,
  formatLocalTime,
  formatMinutes,
  formatMoney,
  useAsync,
  useSession,
} from '@argaman/mobile-core';

import { QuotaBlock } from '@/components/catalog-work';
import { PLAN_TYPE_LABELS, labelFor } from '@argaman/shared-types';

import {
  ACCOUNT_OWNER_ONLY,
  hoursToMinutes,
  isAccountOwner,
  weekdayName,
} from '@argaman/client-core';

/**
 * The plan in force, the weekly rhythm it produces, and what came before it.
 *
 * Read-only, and that is the frozen scope rather than a shortcut: changing a
 * plan is upgrade-only, needs thirty days' notice, and is written as a new
 * version rather than an edit — decisions the office makes with the customer,
 * not a control on a phone. The history is shown because it explains an old
 * invoice: a charge froze its terms when it was issued, so a figure that no
 * longer matches the current plan is usually a version that has since closed.
 */
export default function PlanDetailScreen() {
  const { api, actor } = useSession();
  const params = useLocalSearchParams<{ siteId: string }>();
  const siteId = params.siteId;
  const mayRead = isAccountOwner(actor);

  const load = useCallback(async () => {
    if (!mayRead) return null;
    return getSitePlan(api, siteId);
  }, [api, siteId, mayRead]);

  const state = useAsync(load, [api, siteId, mayRead]);

  if (!mayRead) {
    return (
      <View style={styles.padded}>
        <Note>{ACCOUNT_OWNER_ONLY}</Note>
      </View>
    );
  }

  if (state.loading) return <Loading />;

  if (state.error !== null || state.data === null) {
    return (
      <View style={styles.padded}>
        <ErrorPanel
          message={state.error ?? 'לא ניתן לטעון את המסלול.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const { current, history, patterns } = state.data;
  const earlier = history.filter((version) => version.id !== current?.id);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <SectionTitle>המסלול הנוכחי</SectionTitle>
      {current === null ? (
        <Note>לא הוגדר מסלול לסניף זה. פנו למשרד.</Note>
      ) : (
        <Card>
          <Badge label={labelFor(PLAN_TYPE_LABELS, current.plan_type)} />
          <Row label="ביקורים בחודש" value={String(current.visits_per_month)} />
          <Row label="משך ביקור" value={visitLength(current.hours_per_visit)} />
          <Row label="מחיר חודשי" value={formatMoney(current.monthly_price)} />
          {current.min_visits_guaranteed === null ? null : (
            <Row label="מינימום מובטח" value={String(current.min_visits_guaranteed)} />
          )}
          <Row label="בתוקף מ־" value={formatIsoDate(current.valid_from)} />
          {current.discount_notes === null || current.discount_notes === '' ? null : (
            <Text style={styles.body}>{current.discount_notes}</Text>
          )}
        </Card>
      )}

      <SectionTitle>מועדי הביקורים הקבועים</SectionTitle>
      {patterns.length === 0 ? (
        <Note>לא הוגדרו מועדים קבועים. הביקורים נקבעים מול המשרד.</Note>
      ) : (
        patterns.map((pattern) => (
          <Card key={pattern.id}>
            <Row label="יום" value={`יום ${weekdayName(pattern.day_of_week)}`} />
            <Row label="שעה" value={formatLocalTime(pattern.start_time_local)} />
            <Row label="משך" value={formatMinutes(pattern.duration_minutes)} />
          </Card>
        ))
      )}

      {earlier.length === 0 ? null : (
        <>
          <SectionTitle>מסלולים קודמים</SectionTitle>
          {earlier.map((version) => (
            <Card key={version.id}>
              <Row
                label="תקופה"
                value={`${formatIsoDate(version.valid_from)} – ${
                  version.valid_to === null ? 'היום' : formatIsoDate(version.valid_to)
                }`}
              />
              <Row label="ביקורים בחודש" value={String(version.visits_per_month)} />
              <Row label="מחיר חודשי" value={formatMoney(version.monthly_price)} />
              {version.change_reason === null || version.change_reason === '' ? null : (
                <Text style={styles.body}>{version.change_reason}</Text>
              )}
            </Card>
          ))}
        </>
      )}

      {mayRead ? <QuotaBlock siteId={siteId} /> : null}

      <Note>
        שינוי מסלול הוא שדרוג בלבד ובהודעה מראש, והקפאה נקבעת מול המשרד. שתי הפעולות נרשמות כגרסה
        חדשה; חיוב שכבר יצא לא ישתנה.
      </Note>
    </ScrollView>
  );
}

/** `1.50` hours read back as `שעה וחצי`, rather than as a decimal string. */
function visitLength(hoursPerVisit: string): string {
  const minutes = hoursToMinutes(hoursPerVisit);
  return minutes === null ? `${hoursPerVisit} שעות` : formatMinutes(minutes);
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: '#faf9fb' },
  padded: { flex: 1, padding: 16 },
  body: { fontSize: 15, textAlign: 'right', lineHeight: 22 },
});
