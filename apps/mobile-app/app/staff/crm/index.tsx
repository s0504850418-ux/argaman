import { useCallback } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { getCrmDashboard, listLeads } from '@argaman/api-client';
import type { CrmDashboard, LeadSummary } from '@argaman/api-client';
import {
  Badge,
  Button,
  Card,
  ErrorPanel,
  Loading,
  Row,
  formatInstant,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { LEAD_PIPELINE_STAGES, LEAD_STAGE_LABELS } from '@argaman/shared-types';

import { Heading, OwnerOnly, PagedList, Tile, TileRow } from '@/components/staff-ui';
import { usePagedList } from '@/lib/staff';
import type { PagedState } from '@/lib/staff';

import { leadsRoute } from '@/lib/crm-helpers';
import { FOLLOW_UP_BUCKET_LABELS } from '@/lib/crm-labels';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The screen the office opens in the morning, on the owner's phone.
 *
 * The web's `/crm` (DECISIONS.md section 18): not a pipeline and not a
 * report, but what is owed a person today in the order somebody would work
 * through it — the ones already late, then the ones due, then the ones nobody
 * has picked up — and every card opens the lead, because the next act is
 * always on that screen.
 *
 * The numbers along the top are counts of rows that exist and nothing else
 * (section 4: direct aggregates only; no forecast, no score, no projected
 * revenue). The four reads fail on their own, so a refusal in one costs that
 * section and the other three stand; all four gone is the API being
 * unreachable, and that deserves the reason once rather than four copies.
 */

/** The web reads fifty of each queue; the phone reads the same and offers the rest on request. */
const QUEUE_PAGE = 50;

export default function StaffCrmScreen() {
  return (
    <OwnerOnly>
      <CrmHome />
    </OwnerOnly>
  );
}

function CrmHome() {
  const { api } = useSession();
  const router = useRouter();

  const summaryLoad = useCallback(() => getCrmDashboard(api), [api]);
  const summary = useAsync(summaryLoad, [api]);
  const overdue = usePagedList(
    (cursor) => listLeads(api, { follow_up: 'overdue', cursor, limit: QUEUE_PAGE }),
    [api],
  );
  const today = usePagedList(
    (cursor) => listLeads(api, { follow_up: 'today', cursor, limit: QUEUE_PAGE }),
    [api],
  );
  const unassigned = usePagedList(
    (cursor) => listLeads(api, { unassigned: true, open_only: true, cursor, limit: QUEUE_PAGE }),
    [api],
  );

  const queues: PagedState<LeadSummary>[] = [overdue, today, unassigned];
  const allGone =
    !summary.loading &&
    summary.error !== null &&
    queues.every((queue) => !queue.loading && queue.error !== null);

  if (allGone) {
    return (
      <ScrollView contentContainerStyle={styles.content}>
        <ErrorPanel
          message={summary.error ?? 'הלידים לא נטענו.'}
          reference={summary.errorReference}
          onRetry={() => {
            summary.reload();
            for (const queue of queues) queue.reload();
          }}
        />
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        מה שדורש טיפול היום, לפי הסדר שבו כדאי לעבור עליו. כל שורה מובילה ישירות לליד.
      </Text>
      {/* The lead form opens at the top of the full list (owner instruction, part F). */}
      <Button label="ליד חדש" onPress={() => router.push('/staff/crm/leads?new=1')} />
      <Button label="כל הלידים" tone="secondary" onPress={() => router.push('/staff/crm/leads')} />

      {summary.loading ? (
        <Loading />
      ) : summary.error !== null || summary.data === null ? (
        <ErrorPanel
          message={summary.error ?? 'הסיכום לא נטען.'}
          reference={summary.errorReference}
          onRetry={summary.reload}
        />
      ) : (
        <Summary dashboard={summary.data} />
      )}

      <Heading title="באיחור" description="הכי דחוף. מעקב שהמועד שלו כבר עבר." />
      <LeadQueue state={overdue} empty="אין מעקבים באיחור." />

      <Heading title="להיום" />
      <LeadQueue state={today} empty="אין מעקבים שנקבעו להיום." />

      <Heading
        title="ללא אחראי"
        description="לידים פתוחים שאיש עדיין לא לקח על עצמו. שיוך נעשה ידנית — המערכת אינה משייכת לבד."
      />
      <LeadQueue state={unassigned} empty="לכל הלידים הפתוחים יש אחראי." />
    </ScrollView>
  );
}

/** The counts along the top and the pipeline under them: one read, one section. */
function Summary({ dashboard }: { dashboard: CrmDashboard }) {
  const router = useRouter();

  return (
    <>
      <TileRow>
        <Tile
          label="באיחור"
          value={String(dashboard.follow_ups_overdue)}
          hint="מעקבים שהמועד שלהם עבר"
          onPress={() => router.push(leadsRoute({ followUp: 'overdue' }))}
        />
        <Tile
          label="להיום"
          value={String(dashboard.follow_ups_due_today)}
          hint="מעקבים שנקבעו להיום"
          onPress={() => router.push(leadsRoute({ followUp: 'today' }))}
        />
        <Tile
          label="ללא אחראי"
          value={String(dashboard.unassigned)}
          hint="לידים פתוחים שאיש אינו מטפל בהם"
          onPress={() => router.push(leadsRoute({ unassigned: true }))}
        />
        <Tile
          label="ללא מעקב"
          value={String(dashboard.open_without_follow_up)}
          hint="לידים פתוחים שלא נקבע להם צעד הבא"
        />
        <Tile
          label="לידים חדשים"
          value={String(dashboard.new_leads_last_30_days)}
          hint="נפתחו בשלושים הימים האחרונים"
        />
        <Tile
          label="נסגרו בהצלחה"
          value={String(dashboard.won)}
          hint={`מתוכם ${String(dashboard.converted)} הומרו ללקוח`}
          onPress={() => router.push(leadsRoute({ stage: 'won' }))}
        />
      </TileRow>

      <Heading
        title="הצנרת"
        description="כמה לידים יש בכל שלב. השלבים הריקים מוצגים גם הם, כדי שיהיה ברור היכן נעצרים."
      />
      <TileRow>
        {LEAD_PIPELINE_STAGES.map((stage) => {
          const entry = dashboard.by_stage.find((row) => row.stage === stage);
          return (
            <Tile
              key={stage}
              label={LEAD_STAGE_LABELS[stage]}
              value={String(entry?.count ?? 0)}
              onPress={() => router.push(leadsRoute({ stage }))}
            />
          );
        })}
      </TileRow>
    </>
  );
}

/** One queue of leads, page by page, or the reason it did not come. */
function LeadQueue({ state, empty }: { state: PagedState<LeadSummary>; empty: string }) {
  const router = useRouter();

  return (
    <PagedList state={state} empty={empty} notLoaded="הלידים לא נטענו.">
      {(leads) =>
        leads.map((lead) => (
          <Card key={lead.id} onPress={() => router.push(`/staff/crm/leads/${lead.id}`)}>
            <Text style={styles.title}>{lead.business_name}</Text>
            <Row label="איש קשר" value={lead.contact_name ?? '—'} />
            <Row label="טלפון" value={lead.phone ?? '—'} />
            <Row label="שלב" value={LEAD_STAGE_LABELS[lead.stage]} />
            <Row label="אחראי" value={lead.assigned_employee_name ?? 'ללא אחראי'} />
            <Badge
              label={
                lead.next_follow_up_at === null
                  ? FOLLOW_UP_BUCKET_LABELS.none
                  : formatInstant(lead.next_follow_up_at)
              }
            />
          </Card>
        ))
      }
    </PagedList>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  title: { fontSize: T.body, fontFamily: nativeFonts.body.semibold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
});
