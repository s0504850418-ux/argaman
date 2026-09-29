import { useRouter } from 'expo-router';

import type { FinancialDashboard, TechnicianHourCost } from '@argaman/api-client';
import {
  HOUR_COST_ENTERED_BY_HAND,
  hourCostDerivation,
  hourCostHeadline,
  hourCostInsufficientReasons,
  hourCostOverrideHint,
} from '@argaman/client-core';
import { SectionTitle, formatInstant, formatMoney, formatMonth } from '@argaman/mobile-core';

import { Heading, Tile, TileRow } from '@/components/staff-ui';

/**
 * The owner's money, in one place for the two screens that show it.
 *
 * Since the owner's amendment of DECISIONS.md §28 (2026-09-29) the phone's
 * home face carries only one money row — money in, money out, the difference
 * (`CashFlowTiles`) — and everything fuller sits behind "פירוט"
 * (`/staff/finance/month`): the month's three numbers, the position, the cash
 * flow and the technician hour cost. The components are the same ones the
 * home's second layer used to render, moved here unchanged so the detail
 * screen says exactly what the home used to say; §28's rules bind them all —
 * two numbers never merged, the open balance marked cumulative, VAT marked
 * where a figure carries it, and the difference never called profit (§41).
 */

export interface SoftRead<T> {
  value: T | null;
  error: string | null;
}

/** One section's read: it fails on its own, and the rest of the screen stands. */
export async function softRead<T>(work: () => Promise<T>): Promise<SoftRead<T>> {
  try {
    return { value: await work(), error: null };
  } catch (error: unknown) {
    return { value: null, error: error instanceof Error ? error.message : 'הקריאה נכשלה.' };
  }
}

/**
 * This month: charges created, money received, expenses recorded, three
 * numbers and never one; and on its own row beneath, the position: what is
 * owed in total, and what the plans in force bill.
 */
export function MoneyThisMonth({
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
 * The month's cash flow in three tiles — money in gross as received, money
 * out as recorded, and the difference, which is תזרים and never "profit"
 * (DECISIONS.md §41). The home face's one money row and the detail screen's
 * cash-flow block are these same tiles, so the two never drift apart.
 */
export function CashFlowTiles({
  finance,
  month,
}: {
  finance: FinancialDashboard;
  month: { from: string; to: string };
}) {
  const router = useRouter();
  const flow = finance.cash_flow;
  return (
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
  );
}

/**
 * The cash-flow block with its own heading, as the web shows it (§41): the
 * detail screen's copy of the month's flow.
 */
export function CashFlowRow({
  finance,
  month,
}: {
  finance: FinancialDashboard;
  month: { from: string; to: string };
}) {
  return (
    <>
      <Heading
        title={`תזרים · ${formatMonth(month.from)}`}
        description="כסף שנכנס מול כסף שיצא בחודש. זה לא רווח: הנכנס כולל מע״מ כפי שהתקבל, והיוצא הוא ההוצאות כפי שנרשמו."
      />
      <CashFlowTiles finance={finance} month={month} />
    </>
  );
}

/**
 * The technician hour cost (DECISIONS.md §41), as on the web: computed, or
 * "אין מספיק נתונים" and why; a typed-in figure beside it, marked.
 */
export function HourCostRow({ hourCost }: { hourCost: TechnicianHourCost }) {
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
