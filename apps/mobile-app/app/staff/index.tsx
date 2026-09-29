import { useCallback, useState } from 'react';
import { useRouter } from 'expo-router';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { ChevronDown, ChevronUp } from 'lucide-react-native';
import type { ReactNode } from 'react';

import {
  getBusinessSummary,
  getFinancialDashboard,
  getTechnicianHourCost,
} from '@argaman/api-client';
import type { BusinessSummary, FinancialDashboard, TechnicianHourCost } from '@argaman/api-client';
import { businessDate, businessMonthBounds } from '@argaman/business-rules';
import {
  HOUR_COST_ENTERED_BY_HAND,
  hourCostDerivation,
  hourCostHeadline,
  hourCostInsufficientReasons,
  hourCostOverrideHint,
  ownerAttentionRows,
  PHONE_ATTENTION_PATHS,
} from '@argaman/client-core';
import type { AttentionFormat } from '@argaman/client-core';
import { nativeFonts, palette, radii } from '@argaman/design-tokens';
import {
  Button,
  ErrorPanel,
  Loading,
  Note,
  SectionTitle,
  formatInstant,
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

import { DemoDataSwitch } from '@/components/demo-data-switch';
import { Heading, Tile, TileRow } from '@/components/staff-ui';

/**
 * The staff home: the owner's summary, or the office's pointer to the web.
 *
 * The owner's half is the mirror of the web landing (DECISIONS.md section
 * 18), in the owner's three layers (2026-09-27, evening; drawn as collapsed
 * cards on 2026-09-28, item 10): what needs me now; the money this month
 * with the position beneath it; the business at a glance. Each layer is one
 * card with its title and its headline number, opening to the same tiles
 * from the same endpoints — nothing navigational sits in the body, because
 * navigation is the side menu's. The cash flow and the technician hour cost
 * stay inside the money layer, and the tier gap inside the first, exactly
 * where DECISIONS.md sections 28, 40 and 41 place them on the owner's home.
 * Every number is one the API computes or the length of a list it returns.
 *
 * The office's half: identity, the inbox and expenses (section 41) — its two
 * acts, in the open — and the pointer to the web.
 */
export default function StaffHomeScreen() {
  const { actor } = useSession();
  const employee = actor?.actor_type === 'employee' ? actor : null;

  if (employee?.role === 'owner_admin') return <OwnerHome />;
  return <OfficeHome />;
}

/**
 * The office: who is signed in, their two acts, and where the rest lives.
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
          fontSize: profile.text.screenTitle,
          fontFamily: nativeFonts.heading.extrabold,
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

      <Note>
        ניהול המערכת — לקוחות, ביקורים, קריאות, אישורים וכספים — נעשה בממשק הניהול במחשב. באפליקציה
        זמינים ההודעות, רישום הוצאות ורשימת הצוות.
      </Note>

      {employee?.role === 'office_staff' ? (
        <Button label="רישום הוצאה" onPress={() => router.push('/staff/expenses')} />
      ) : null}
      <Button label="הודעות" tone="secondary" onPress={() => router.push('/staff/notifications')} />
      <Button label="הצוות" tone="secondary" onPress={() => router.push('/staff/team')} />

      <DemoDataSwitch />
    </ScrollView>
  );
}

interface SoftRead<T> {
  value: T | null;
  error: string | null;
}

async function softRead<T>(work: () => Promise<T>): Promise<SoftRead<T>> {
  try {
    return { value: await work(), error: null };
  } catch (error: unknown) {
    return { value: null, error: error instanceof Error ? error.message : 'הקריאה נכשלה.' };
  }
}

interface OwnerDashboard {
  today: string;
  month: { from: string; to: string };
  summary: SoftRead<BusinessSummary>;
  finance: SoftRead<FinancialDashboard>;
  hourCost: SoftRead<TechnicianHourCost>;
}

/**
 * The rows of "what needs me now" come from client-core (`ownerAttentionRows`),
 * the same rows the web shows; the phone gives them its own addresses and
 * formatting.
 */
const ATTENTION_FORMAT: AttentionFormat = {
  instant: formatInstant,
  money: formatMoney,
  date: formatIsoDate,
  time: formatLocalTime,
};

function OwnerHome() {
  const { api, actor } = useSession();
  const profile = useUiProfile();
  // The header's demonstration switch changes what every read returns
  // (DECISIONS.md §42); the identity reload it triggers re-runs the load.
  const showDemo = actor?.actor_type === 'employee' ? actor.show_demo_data : undefined;

  const load = useCallback(async (): Promise<OwnerDashboard> => {
    const now = new Date();
    const today = businessDate(now);
    // The month turns over at midnight in Jerusalem, not in UTC.
    const month = businessMonthBounds(now);
    const [summary, finance, hourCost] = await Promise.all([
      softRead(() => getBusinessSummary(api)),
      softRead(() => getFinancialDashboard(api, { from: month.from, to: month.to })),
      softRead(() => getTechnicianHourCost(api, { month: month.from.slice(0, 7) })),
    ]);
    return { today, month, summary, finance, hourCost };
  }, [api]);
  const state = useAsync(load, [api, showDemo]);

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
  const summary = data.summary.value;
  const finance = data.finance.value;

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
  const attentionCount = (attentionRows?.length ?? 0) + tierGap.length;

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

      {summary === null && finance === null ? (
        <ErrorPanel
          message={data.summary.error ?? data.finance.error ?? 'לא ניתן לקרוא את הנתונים כרגע.'}
          onRetry={state.reload}
        />
      ) : null}

      {/* 1 — what needs me now. */}
      <LayerCard
        title="מה דורש טיפול"
        headline={String(attentionCount)}
        urgent={(attentionRows ?? []).some((row) => row.kind === 'open_sos')}
      >
        {attentionRows === null ? (
          data.summary.error === null ? null : (
            <Note>מה שממתין לך לא נטען. {data.summary.error}</Note>
          )
        ) : (
          <NeedsMeNow rows={attentionRows} />
        )}
        {summary === null || tierGap.length === 0 ? null : <TierGap tickets={tierGap} />}
      </LayerCard>

      {/* 2 — the money this month, the position beneath it, and with them
          the cash flow and the hour cost (DECISIONS.md §28, §41). */}
      <LayerCard
        title="כסף החודש"
        headline={finance === null ? '—' : formatMoney(finance.receipts.net_total)}
      >
        {finance === null ? (
          data.finance.error === null ? null : (
            <Note>נתוני הכספים לא נטענו. {data.finance.error}</Note>
          )
        ) : (
          <>
            <MoneyThisMonth finance={finance} month={data.month} />
            <CashFlowRow finance={finance} month={data.month} />
          </>
        )}
        {data.hourCost.value === null ? (
          data.hourCost.error === null ? null : (
            <Note>עלות שעת הטכנאי לא נטענה. {data.hourCost.error}</Note>
          )
        ) : (
          <HourCostRow hourCost={data.hourCost.value} />
        )}
      </LayerCard>

      {/* 3 — the business at a glance. */}
      <LayerCard
        title="העסק במבט"
        headline={summary === null ? '—' : String(summary.customers.active)}
      >
        {summary === null ? (
          data.summary.error === null ? null : (
            <Note>המספרים לא נטענו. {data.summary.error}</Note>
          )
        ) : (
          <BusinessAtAGlance summary={summary} finance={finance} today={data.today} />
        )}
      </LayerCard>
    </ScrollView>
  );
}

/**
 * One layer (owner instruction, 2026-09-28, item 10): a collapsed card
 * carrying its title and its headline number; a press opens the tiles.
 */
function LayerCard({
  title,
  headline,
  urgent = false,
  children,
}: {
  title: string;
  headline: string;
  urgent?: boolean;
  children: ReactNode;
}) {
  const profile = useUiProfile();
  const [openState, setOpen] = useState(false);
  return (
    <View
      style={{
        borderRadius: radii.lg,
        borderWidth: 1,
        borderColor: palette.line,
        ...(urgent ? { borderTopWidth: 4, borderTopColor: palette.err } : {}),
        backgroundColor: palette.white,
        overflow: 'hidden',
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: openState }}
        onPress={() => {
          setOpen((current) => !current);
        }}
        style={({ pressed }) => ({
          flexDirection: 'row-reverse',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: profile.space.cardPadding,
          backgroundColor: pressed ? palette.base : palette.white,
        })}
      >
        <Text
          style={{
            fontSize: profile.text.cardTitle,
            fontFamily: nativeFonts.heading.bold,
            color: palette.ink,
          }}
        >
          {title}
        </Text>
        <View style={{ flexDirection: 'row-reverse', alignItems: 'center', gap: 10 }}>
          <Text
            style={{
              fontSize: profile.text.bigNumber - 4,
              fontFamily: nativeFonts.heading.extrabold,
              color: urgent ? palette.err : palette.ink,
            }}
          >
            {headline}
          </Text>
          {openState ? (
            <ChevronUp color={palette.muted} size={20} />
          ) : (
            <ChevronDown color={palette.muted} size={20} />
          )}
        </View>
      </Pressable>
      {openState ? (
        <View
          style={{
            padding: profile.space.cardPadding,
            paddingTop: 0,
            gap: 10,
          }}
        >
          {children}
        </View>
      ) : null}
    </View>
  );
}

/**
 * Layer 1 — what needs me now: one tile per record, each opening it; a kind
 * with nothing in it is left out. An open emergency stands out (§28).
 */
function NeedsMeNow({ rows }: { rows: ReturnType<typeof ownerAttentionRows> }) {
  const router = useRouter();
  const profile = useUiProfile();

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
        אין כרגע דבר שממתין לך.
      </Text>
    );
  }
  return (
    <>
      {rows.map((row) => (
        <Tile
          key={row.key}
          label={row.what}
          value={row.label}
          hint={[row.detail, ...row.flags].join(' · ')}
          danger={row.kind === 'open_sos'}
          onPress={() => router.push(row.href)}
        />
      ))}
    </>
  );
}

/** The tier gap (DECISIONS.md §40): flagged inside the first layer. */
function TierGap({ tickets }: { tickets: NonNullable<BusinessSummary['tickets_tier_gap']> }) {
  const router = useRouter();
  return (
    <>
      <Heading
        title="פער בין הזמן המשוער לזמן בפועל"
        description="הזמן המשוער לפי המחירון הוא הערכה. פער של יותר מחצי השעה מסומן כאן לבדיקה: ההערכה או העבודה."
      />
      {tickets.map((ticket) => (
        <Tile
          key={ticket.id}
          label={`${ticket.title} · ${ticket.site_name}`}
          value={`${formatMinutes(ticket.actual_minutes)} בפועל`}
          hint={`זמן משוער לפי המחירון: ${formatMinutes(ticket.estimate_minutes)}`}
          onPress={() => router.push(`/staff/tickets/${ticket.id}`)}
        />
      ))}
    </>
  );
}

/**
 * Layer 2 — this month: charges created, money received, expenses recorded,
 * three numbers and never one; and on its own row beneath, the position: what
 * is owed in total, and what the plans in force bill.
 */
function MoneyThisMonth({
  finance,
  month,
}: {
  finance: FinancialDashboard;
  month: { from: string; to: string };
}) {
  const router = useRouter();
  const financeHref = `/staff/finance?from=${month.from}&to=${month.to}`;
  return (
    <>
      <Heading
        title={`הכסף החודש · ${formatMonth(month.from)}`}
        description="גבולות החודש לפי שעון ישראל. חיובים שנוצרו ותקבולים בפועל הם שני מספרים נפרדים."
      />
      <TileRow>
        <Tile
          label="חיובים שנוצרו"
          value={formatMoney(finance.charges.net_total)}
          hint={`${String(finance.charges.charge_count)} חיובים · לפני מע״מ · מה חויב, לא מה שהתקבל`}
          onPress={() => router.push(financeHref)}
        />
        <Tile
          label="תקבולים בפועל"
          value={formatMoney(finance.receipts.net_total)}
          hint={`${String(finance.receipts.payment_count)} תשלומים · לפני מע״מ · התקבל כולל מע״מ: ${formatMoney(finance.receipts.total)}`}
          onPress={() => router.push(financeHref)}
        />
        <Tile
          label="הוצאות שנרשמו"
          value={formatMoney(finance.expenses.total)}
          hint="כפי שנרשמו, בלי הפרדת מע״מ · נרשם, לא בהכרח שולם"
          onPress={() => router.push('/staff/expenses')}
        />
      </TileRow>

      <SectionTitle>מצטבר וצפי</SectionTitle>
      <TileRow>
        {/* What customers owe, without the credits some of them hold (shown apart). */}
        <Tile
          label="חובות פתוחים · מצטבר"
          value={formatMoney(finance.receivables.owed_total)}
          hint={`מצטבר, כל הזמנים — לא חודשי · ${String(finance.receivables.owed_site_count)} סניפים · כולל מע״מ, בניכוי הזיכויים של אותו סניף`}
          onPress={() => router.push('/staff/finance')}
        />
        {finance.receivables.credit_site_count > 0 ? (
          <Tile
            label="יתרות זכות של לקוחות"
            value={formatMoney(finance.receivables.credit_total)}
            hint={`${String(finance.receivables.credit_site_count)} סניפים שזיכוייהם עולים על מה שלא שולם · לא מקוזז מהחובות`}
            onPress={() => router.push('/staff/finance')}
          />
        ) : null}
        <Tile
          label="צפי חיובים לפי מסלולים"
          value={formatMoney(finance.expected_billing.next_period.monthly_total)}
          hint={`ל${formatMonth(finance.expected_billing.next_period.period_start)}, לפי ${String(finance.expected_billing.next_period.plan_count)} מסלולים שיהיו בתוקף בראשון לחודש · לפני מע״מ · בלי לידים והצעות`}
          onPress={() => router.push('/staff/finance')}
        />
      </TileRow>
    </>
  );
}

/**
 * Layer 3 — the business at a glance: active customers, sites and plans; and
 * today's visits (planned / done) and the tickets still open.
 */
function BusinessAtAGlance({
  summary,
  finance,
  today,
}: {
  summary: BusinessSummary;
  finance: FinancialDashboard | null;
  today: string;
}) {
  const router = useRouter();
  // A plan in force today on an active site is what the finance dashboard
  // lists for expected billing; the count is the length of that list, split
  // by the plan's own type. A frozen plan is in force and not "active".
  const plans = finance?.expected_billing.by_site ?? null;
  const activePlans = plans?.filter((plan) => plan.plan_type === 'standard').length ?? null;
  const frozenPlans = plans?.filter((plan) => plan.plan_type === 'frozen').length ?? 0;

  const visits = summary.visits_today;
  // Planned is every visit set for today that was not cancelled; done is
  // what was completed. The in-between and the cancelled are in the hint.
  const planned = visits.scheduled + visits.in_progress + visits.completed;

  const tickets = summary.tickets_open;
  const openTickets = tickets.open + tickets.assigned_to_visit + tickets.in_progress;

  return (
    <>
      <TileRow>
        <Tile
          label="לקוחות פעילים"
          value={String(summary.customers.active)}
          hint="לקוחות במצב פעיל"
          onPress={() => router.push('/staff/customers')}
        />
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

      <SectionTitle>היום · {formatIsoDateLong(today)}</SectionTitle>
      <TileRow>
        <Tile
          label="ביקורים היום (מתוכננים / בוצעו)"
          value={`${String(planned)} / ${String(visits.completed)}`}
          hint={`${String(visits.in_progress)} בביצוע · ${String(visits.cancelled)} בוטלו`}
          onPress={() => router.push('/staff/visits')}
        />
        <Tile
          label="קריאות פתוחות"
          value={String(openTickets)}
          hint={`${String(tickets.open)} ממתינות לשיבוץ · ${String(tickets.assigned_to_visit)} משויכות לביקור · ${String(tickets.in_progress)} בביצוע`}
          onPress={() => router.push('/staff/tickets')}
        />
      </TileRow>
    </>
  );
}

/**
 * The month's cash flow — תזרים, never "profit" (DECISIONS.md §41), as on the
 * web: money in gross as received, money out as recorded, and the difference.
 */
function CashFlowRow({
  finance,
  month,
}: {
  finance: FinancialDashboard;
  month: { from: string; to: string };
}) {
  const router = useRouter();
  const flow = finance.cash_flow;
  return (
    <>
      <Heading
        title={`תזרים · ${formatMonth(month.from)}`}
        description="כסף שנכנס מול כסף שיצא בחודש. זה לא רווח: הנכנס כולל מע״מ כפי שהתקבל, והיוצא הוא ההוצאות כפי שנרשמו."
      />
      <TileRow>
        <Tile
          label="נכנס"
          value={formatMoney(flow.money_in)}
          hint={`${String(flow.payment_count)} תשלומים · כולל מע״מ, כפי שהתקבל`}
          onPress={() => router.push(`/staff/finance?from=${month.from}&to=${month.to}`)}
        />
        <Tile
          label="יצא"
          value={formatMoney(flow.money_out)}
          hint={`${String(flow.expense_count)} הוצאות · כפי שנרשמו`}
          onPress={() => router.push('/staff/expenses')}
        />
        <Tile
          label="הפרש (נכנס פחות יצא)"
          value={formatMoney(flow.difference)}
          hint="תזרים, לא רווח"
        />
      </TileRow>
    </>
  );
}

/**
 * The technician hour cost (DECISIONS.md §41), as on the web: computed, or
 * "אין מספיק נתונים" and why; a typed-in figure beside it, marked.
 */
function HourCostRow({ hourCost }: { hourCost: TechnicianHourCost }) {
  const router = useRouter();
  const computed = hourCost.computed;
  const open = () => router.push('/staff/expenses/hour-cost');
  return (
    <>
      <Heading
        title={`עלות שעת טכנאי · ${formatMonth(hourCost.from)}`}
        description="עלויות צוות השטח בחודש חלקי השעות שבוצעו בפועל. לא שעות מתוכננות."
      />
      <TileRow>
        <Tile
          label="מחושב"
          value={hourCostHeadline(computed, formatMoney)}
          hint={
            computed.status === 'computed'
              ? hourCostDerivation(hourCost.derivation, formatMoney)
              : hourCostInsufficientReasons(computed.reasons)
          }
          onPress={open}
        />
        {hourCost.override === null ? null : (
          <Tile
            label={HOUR_COST_ENTERED_BY_HAND}
            value={`${formatMoney(hourCost.override.amount)} לשעה`}
            hint={hourCostOverrideHint(hourCost.override, formatInstant)}
            onPress={open}
          />
        )}
      </TileRow>
    </>
  );
}
