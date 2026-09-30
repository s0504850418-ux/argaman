import { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'expo-router';
import { AppState, ScrollView, StyleSheet, Text, View } from 'react-native';

import {
  getBusinessSummary,
  getFinancialDashboard,
  getTechnicianHourCost,
} from '@argaman/api-client';
import type { BusinessSummary, FinancialDashboard, TechnicianHourCost } from '@argaman/api-client';
import { businessDate, businessMonthBounds } from '@argaman/business-rules';
import {
  ATTENTION_AUDIENCE_LABELS,
  ownerAttentionRows,
  PHONE_ATTENTION_PATHS,
} from '@argaman/client-core';
import type { AttentionAudience, AttentionFormat } from '@argaman/client-core';
import { nativeFonts, palette } from '@argaman/design-tokens';
import {
  ActionRow,
  Button,
  Chip,
  ErrorPanel,
  Loading,
  Note,
  SectionTitle,
  createSecureSessionStore,
  formatInstant,
  formatInstantTime,
  formatMinutes,
  formatIsoDate,
  formatIsoDateLong,
  formatLocalTime,
  formatMoney,
  formatMonth,
  useAsync,
  useSession,
  useUiProfile,
} from '@argaman/mobile-core';
import { EMPLOYEE_ROLE_LABELS } from '@argaman/shared-types';

import { CashFlowTiles, softRead } from '@/components/owner-money';
import type { SoftRead } from '@/components/owner-money';
import { Heading, Tile, TileRow } from '@/components/staff-ui';
import { readOpsSummary } from '@/lib/ops-summary';
import type { OpsSummaryReading } from '@/lib/ops-summary';

/**
 * The staff home: the owner's summary, or the office's pointer to the web.
 *
 * The owner's half is one open scroll, nothing collapsed (DECISIONS.md §28;
 * reordered 2026-09-30, round 2d item 1.6, on the owner's instruction — the
 * amendment text rides the round's docs commit, pending approval): the
 * operations dashboard first, no money in it — visits of the period as done
 * of planned behind a "היום / החודש" pair, technicians in the field now
 * (arrived and not finished, emergencies included), active customers, and
 * the open emergencies (red when any) — offline it shows the last loaded
 * numbers with "נכון ל<שעה>"; then "דורש טיפול" open, its most urgent rows
 * split "ממתין לך" / "ממתין ללקוח" with "הכול" expanding in place; then the
 * money, lower as asked: the cumulative open balance, one "כסף החודש" row
 * (in · out · the difference, never "profit", §41) with the fuller month and
 * the technician hour cost behind "פירוט"; and one "העסק במבט" row (sites ·
 * plans). Same roles see the money as before — only lower. Every number is
 * one the API computes or the length of a list it returns. Nothing
 * navigational sits in the body — navigation is the side menu's.
 *
 * The office's half: identity, the inbox and expenses (section 41) — its two
 * acts, in the open — and the pointer to the web. The operations dashboard
 * is NOT here: DECISIONS.md §18 keeps the office's phone surface minimal
 * ("only the owner gets the phone"), so the office reads it on the web.
 */
export default function StaffHomeScreen() {
  const { actor } = useSession();
  const employee = actor?.actor_type === 'employee' ? actor : null;

  if (employee?.role === 'owner_admin') return <OwnerHome />;
  return <OfficeHome />;
}

/**
 * The office: who is signed in, the same three capabilities as always —
 * recording an expense, the inbox, the team directory — as nav rows in the
 * template (round 2c item 12), and one line at the bottom saying where the
 * rest lives. The demonstration switch left this body: the header's eye
 * covers the office too (item 13), and profile-screen keeps its settings
 * switch.
 */
function OfficeHome() {
  const { actor } = useSession();
  const router = useRouter();
  const profile = useUiProfile();
  const employee = actor?.actor_type === 'employee' ? actor : null;

  return (
    <ScrollView
      contentContainerStyle={{
        padding: profile.space.screenPadding,
        gap: 12,
        backgroundColor: palette.base,
        flexGrow: 1,
      }}
    >
      <Text
        style={{
          fontSize: profile.text.cardTitle,
          fontFamily: nativeFonts.heading.bold,
          color: palette.ink,
          textAlign: 'right',
        }}
      >
        שלום {actor?.full_name ?? ''}
      </Text>
      {employee === null ? null : (
        <Text
          style={{
            fontSize: profile.text.help,
            fontFamily: nativeFonts.body.regular,
            color: palette.muted,
            textAlign: 'right',
          }}
        >
          {EMPLOYEE_ROLE_LABELS[employee.role]}
        </Text>
      )}

      {employee?.role === 'office_staff' ? (
        <ActionRow
          title="רישום הוצאה"
          explanation="רישום הוצאה חדשה מהטלפון"
          onPress={() => router.push('/staff/expenses')}
        />
      ) : null}
      <ActionRow
        title="הודעות"
        explanation="מה שהמערכת שלחה אליך"
        onPress={() => router.push('/staff/notifications')}
      />
      <ActionRow
        title="הצוות"
        explanation="רשימת הטלפונים של צוות ארגמן"
        onPress={() => router.push('/staff/team')}
      />

      <View style={{ flexGrow: 1 }} />
      <Text
        style={{
          fontSize: profile.text.help,
          fontFamily: nativeFonts.body.regular,
          color: palette.muted,
          textAlign: 'right',
        }}
      >
        ניהול המערכת המלא — לקוחות, ביקורים, קריאות וכספים — נעשה בממשק הניהול במחשב.
      </Text>
    </ScrollView>
  );
}

interface OwnerDashboard {
  today: string;
  month: { from: string; to: string };
  ops: SoftRead<OpsSummaryReading>;
  summary: SoftRead<BusinessSummary>;
  finance: SoftRead<FinancialDashboard>;
  hourCost: SoftRead<TechnicianHourCost>;
}

/**
 * The rows of "דורש טיפול" come from client-core (`ownerAttentionRows`),
 * the same rows the web shows; the phone gives them its own addresses and
 * formatting.
 */
const ATTENTION_FORMAT: AttentionFormat = {
  instant: formatInstant,
  money: formatMoney,
  date: formatIsoDate,
  time: formatLocalTime,
};

/** A row of "דורש טיפול": the record, the needed act, and whose move it waits on. */
interface HomeAttentionRow {
  key: string;
  audience: AttentionAudience;
  /** The needed act, in the owner's words. */
  what: string;
  /** The record: a site, a customer, a lead. */
  label: string;
  hint: string;
  danger: boolean;
  href: string;
}

function OwnerHome() {
  const { api, actor } = useSession();
  const profile = useUiProfile();
  const router = useRouter();
  // The header's demonstration switch changes what every read returns
  // (DECISIONS.md §42); the identity reload it triggers re-runs the load.
  const showDemo = actor?.actor_type === 'employee' ? actor.show_demo_data : undefined;
  // The operations dashboard's tab pair: the visits metric by today or by the
  // business month. The current-state metrics ignore it.
  const [opsPeriod, setOpsPeriod] = useState<'today' | 'month'>('today');
  // The last loaded numbers, for when the signal is gone (round 2d item 1.6).
  const opsStore = useMemo(() => createSecureSessionStore(), []);

  const load = useCallback(async (): Promise<OwnerDashboard> => {
    const now = new Date();
    const today = businessDate(now);
    // The month turns over at midnight in Jerusalem, not in UTC.
    const month = businessMonthBounds(now);
    const [ops, summary, finance, hourCost] = await Promise.all([
      softRead(() => readOpsSummary(api, opsStore)),
      softRead(() => getBusinessSummary(api)),
      softRead(() => getFinancialDashboard(api, { from: month.from, to: month.to })),
      softRead(() => getTechnicianHourCost(api, { month: month.from.slice(0, 7) })),
    ]);
    return { today, month, ops, summary, finance, hourCost };
  }, [api, opsStore]);
  const state = useAsync(load, [api, showDemo]);

  // Fresh on return, not only on mount (§28, amended 2026-09-29): the owner
  // pockets the phone and opens it hours later; the numbers reload when the
  // app comes back to the foreground. Local to this screen and removed with
  // it — the offline provider keeps its own AppState listener for syncing.
  const reload = state.reload;
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (status) => {
      if (status === 'active') reload();
    });
    return () => {
      subscription.remove();
    };
  }, [reload]);

  if (state.loading) return <Loading label="טוען את לוח הבקרה…" />;
  if (state.error !== null || state.data === null) {
    return (
      <View
        style={{
          flex: 1,
          padding: profile.space.screenPadding,
          gap: 10,
          backgroundColor: palette.base,
        }}
      >
        <ErrorPanel
          message={state.error ?? 'לוח הבקרה לא נטען.'}
          reference={state.errorReference}
          onRetry={state.reload}
        />
      </View>
    );
  }

  const data = state.data;
  const ops = data.ops.value;
  const summary = data.summary.value;
  const finance = data.finance.value;
  const opsWindow =
    ops === null
      ? null
      : opsPeriod === 'month'
        ? ops.summary.visits.month
        : ops.summary.visits.today;

  const attentionRows =
    summary?.attention !== undefined
      ? ownerAttentionRows(summary.attention, {
          paths: PHONE_ATTENTION_PATHS,
          format: ATTENTION_FORMAT,
          longOpenHours: summary.sos_open.long_open_hours ?? 6,
          now: new Date(),
        })
      : null;
  const tierGap = summary?.tickets_tier_gap ?? [];
  const homeRows: HomeAttentionRow[] | null =
    attentionRows === null
      ? null
      : [
          ...attentionRows.map((row) => ({
            key: row.key,
            audience: row.audience,
            what: row.what,
            label: row.label,
            hint: [row.detail, ...row.flags].join(' · '),
            danger: row.kind === 'open_sos',
            href: row.href,
          })),
          // The tier gap (DECISIONS.md §40), folded in as the least urgent of
          // the owner's rows: it is a review, not an emergency.
          ...tierGap.map((ticket) => ({
            key: `tier-gap-${ticket.id}`,
            audience: 'owner' as const,
            what: 'פער בין הזמן המשוער לזמן בפועל',
            label: `${ticket.title} · ${ticket.site_name}`,
            hint: `${formatMinutes(ticket.actual_minutes)} בפועל · זמן משוער לפי המחירון: ${formatMinutes(ticket.estimate_minutes)}`,
            danger: false,
            href: `/staff/tickets/${ticket.id}`,
          })),
        ];

  const openSos = summary?.sos_open.count ?? null;

  return (
    <ScrollView
      contentContainerStyle={{
        padding: profile.space.screenPadding,
        gap: 12,
        backgroundColor: palette.base,
        paddingBottom: 28,
      }}
    >
      <Text
        style={{
          fontSize: profile.text.screenTitle,
          fontFamily: nativeFonts.heading.extrabold,
          color: palette.ink,
          textAlign: 'right',
        }}
      >
        שלום {actor?.full_name ?? ''}
      </Text>
      <Text
        style={{
          fontSize: profile.text.help,
          fontFamily: nativeFonts.body.regular,
          color: palette.muted,
          textAlign: 'right',
        }}
      >
        מצב העסק במבט אחד, נכון ל{formatIsoDateLong(data.today)}. כל הסכומים לפני מע״מ אלא אם צוין
        אחרת.
      </Text>

      {ops === null && summary === null && finance === null ? (
        <ErrorPanel
          message={
            data.ops.error ??
            data.summary.error ??
            data.finance.error ??
            'לא ניתן לקרוא את הנתונים כרגע.'
          }
          onRetry={state.reload}
        />
      ) : null}

      {/* The operations dashboard first (round 2d item 1.6): no money in it.
          Offline it is the last loaded numbers, said so with their hour. */}
      <SectionTitle>תפעול</SectionTitle>
      {ops?.fromCache ? (
        <Note>
          אין קליטה — מוצגים הנתונים האחרונים שנטענו, נכון ל{formatInstantTime(ops.fetchedAt)}.
        </Note>
      ) : null}
      {ops === null && data.ops.error !== null ? (
        <Note>נתוני התפעול לא נטענו. {data.ops.error}</Note>
      ) : null}
      <View style={styles.tabs}>
        <Chip label="היום" active={opsPeriod === 'today'} onPress={() => setOpsPeriod('today')} />
        <Chip label="החודש" active={opsPeriod === 'month'} onPress={() => setOpsPeriod('month')} />
      </View>
      <TileRow>
        <Tile
          label={opsPeriod === 'month' ? 'ביקורים בוצעו החודש' : 'ביקורים בוצעו היום'}
          value={
            opsWindow === null ? '—' : `${String(opsWindow.done)} מתוך ${String(opsWindow.planned)}`
          }
          hint="מתוכננים — בלי ביקורים שבוטלו; בוצעו — הטכנאי הגיע"
          // The board's filters hold no month window, so the month figure is a
          // number and not a door (owner instruction: only an existing filter
          // makes a metric clickable).
          {...(opsPeriod === 'today' ? { onPress: () => router.push('/staff/visits') } : {})}
        />
        <Tile
          label="טכנאים בשטח עכשיו"
          value={ops === null ? '—' : String(ops.summary.technicians_in_field)}
          hint="הגיעו ולא סיימו — ביקורים וקריאות חירום · מצב נוכחי"
          onPress={() => router.push('/staff/visits?status=in_progress')}
        />
        <Tile
          label="לקוחות פעילים"
          value={ops === null ? '—' : String(ops.summary.customers.active)}
          hint="מצב נוכחי — אינו תלוי בתקופה"
          onPress={() => router.push('/staff/customers')}
        />
        <Tile
          label="קריאות חירום פתוחות"
          value={openSos === null ? '—' : String(openSos)}
          danger={(openSos ?? 0) > 0}
          {...(summary === null
            ? {}
            : {
                hint:
                  summary.sos_open.oldest === null
                    ? 'אף קריאה אינה ממתינה למענה'
                    : `הוותיקה: ${summary.sos_open.oldest.site_name}`,
              })}
          onPress={() => router.push('/staff/sos')}
        />
      </TileRow>

      {/* "דורש טיפול", open: the most urgent rows, split by whose move each
          waits on, and "הכול" expanding the rest in place. */}
      <SectionTitle>דורש טיפול</SectionTitle>
      {homeRows === null ? (
        data.summary.error === null ? null : (
          <Note>מה שממתין לטיפול לא נטען. {data.summary.error}</Note>
        )
      ) : (
        <AttentionSection rows={homeRows} />
      )}

      {/* The money, below the operations (round 2d item 1.6): the same owner
          sees it as before, only lower. The open balance is a position:
          cumulative and marked so, with its VAT marking (§28); "כסף החודש" is
          in · out · the difference — תזרים, never "profit" (§41); the fuller
          month sits behind "פירוט". */}
      <Heading
        title={`כסף החודש · ${formatMonth(data.month.from)}`}
        description="כסף שנכנס מול כסף שיצא החודש. זה לא רווח: הנכנס כולל מע״מ כפי שהתקבל."
      />
      <TileRow>
        <Tile
          label="חובות פתוחים · מצטבר"
          value={finance === null ? '—' : formatMoney(finance.receivables.owed_total)}
          {...(finance === null
            ? {}
            : {
                hint: `מצטבר, כל הזמנים — לא חודשי · ${String(finance.receivables.owed_site_count)} סניפים · כולל מע״מ, בניכוי הזיכויים של אותו סניף`,
              })}
          onPress={() => router.push('/staff/finance')}
        />
      </TileRow>
      {finance === null ? (
        data.finance.error === null ? null : (
          <Note>נתוני הכספים לא נטענו. {data.finance.error}</Note>
        )
      ) : (
        <CashFlowTiles finance={finance} month={data.month} />
      )}
      <Button label="פירוט" tone="secondary" onPress={() => router.push('/staff/finance/month')} />

      {/* "העסק במבט", one row: sites · plans (the customers count moved to
          the operations dashboard on top). */}
      <Heading title="העסק במבט" />
      {summary === null ? (
        data.summary.error === null ? null : (
          <Note>המספרים לא נטענו. {data.summary.error}</Note>
        )
      ) : (
        <BusinessAtAGlance summary={summary} finance={finance} />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row-reverse', gap: 8 },
});

/** How many of the most urgent rows the section shows before "הכול". */
const ATTENTION_PREVIEW = 3;

/**
 * "דורש טיפול": the most urgent rows first — the kinds already come in the
 * owner's urgency order — grouped by whose move each waits on (§28, amended
 * 2026-09-29), and "הכול (N)" laying out the rest in place, on the same open
 * scroll. Nothing here is collapsed: the preview is a length, not a lid.
 */
function AttentionSection({ rows }: { rows: HomeAttentionRow[] }) {
  const router = useRouter();
  const profile = useUiProfile();
  const [shownCount, setShownCount] = useState(ATTENTION_PREVIEW);

  if (rows.length === 0) {
    return (
      <Text
        style={{
          fontSize: profile.text.help,
          fontFamily: nativeFonts.body.regular,
          color: palette.muted,
          textAlign: 'right',
        }}
      >
        אין כרגע קריאות חירום ללא מענה או ביקורים ללא טכנאי
      </Text>
    );
  }

  const shown = rows.slice(0, shownCount);
  return (
    <>
      {(['owner', 'customer'] as const).map((audience) => {
        const group = shown.filter((row) => row.audience === audience);
        if (group.length === 0) return null;
        return (
          <View key={audience} style={{ gap: 10 }}>
            <Heading title={ATTENTION_AUDIENCE_LABELS[audience]} />
            {group.map((row) => (
              <Tile
                key={row.key}
                label={row.what}
                value={row.label}
                hint={row.hint}
                danger={row.danger}
                onPress={() => router.push(row.href)}
              />
            ))}
          </View>
        );
      })}
      {rows.length > shown.length ? (
        <Button
          label={`הכול (${String(rows.length)})`}
          tone="secondary"
          onPress={() => {
            setShownCount(rows.length);
          }}
        />
      ) : null}
    </>
  );
}

/**
 * "העסק במבט" — one row: active customers, sites and plans, each with its
 * full name and each opening its list.
 */
function BusinessAtAGlance({
  summary,
  finance,
}: {
  summary: BusinessSummary;
  finance: FinancialDashboard | null;
}) {
  const router = useRouter();
  // A plan in force today on an active site is what the finance dashboard
  // lists for expected billing; the count is the length of that list, split
  // by the plan's own type. A frozen plan is in force and not "active".
  const plans = finance?.expected_billing.by_site ?? null;
  const activePlans = plans?.filter((plan) => plan.plan_type === 'standard').length ?? null;
  const frozenPlans = plans?.filter((plan) => plan.plan_type === 'frozen').length ?? 0;

  return (
    <TileRow>
      <Tile
        label="סניפים פעילים"
        value={String(summary.sites.active)}
        hint="סניפים במצב פעיל"
        onPress={() => router.push('/staff/customers?view=sites&status=active')}
      />
      {activePlans === null ? null : (
        <Tile
          label="מסלולים פעילים"
          value={String(activePlans)}
          hint={
            frozenPlans === 0
              ? 'מסלולים בתוקף היום על סניפים פעילים'
              : `ועוד ${String(frozenPlans)} מוקפאים · בתוקף היום על סניפים פעילים`
          }
          onPress={() => router.push('/staff/finance')}
        />
      )}
    </TileRow>
  );
}
