import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { createHourCostOverride, getTechnicianHourCost } from '@argaman/api-client';
import { addMonthsToIsoDate, businessMonthBounds } from '@argaman/business-rules';
import {
  HOUR_COST_ENTERED_BY_HAND,
  HOUR_COST_NOT_ENOUGH_DATA,
  hourCostDerivation,
  hourCostHeadline,
  hourCostInsufficientReasons,
  hourCostOverrideHint,
} from '@argaman/client-core';
import {
  ActionRow,
  BottomSheet,
  Button,
  Card,
  ErrorPanel,
  Field,
  Note,
  NumberField,
  Row,
  formatInstant,
  formatMoney,
  formatMonth,
  normaliseAmount,
  useAsync,
  useSession,
} from '@argaman/mobile-core';
import { asBranded } from '@argaman/shared-types';
import type { IsoDate } from '@argaman/shared-types';

import { Heading, Loaded, OwnerOnly, Tile, TileRow } from '@/components/staff-ui';
import { useAction } from '@/lib/staff';

import { fieldProfile, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * The technician hour cost, month by month — the web's /expenses/hour-cost
 * on the owner's phone (DECISIONS.md §18 mirror rule, §41 for the figure).
 *
 * Computed, never typed: field-crew costs in the month divided by the hours
 * actually worked. A month under either floor says "אין מספיק נתונים" and why.
 * A figure the owner types in stands beside the computed one, marked "הוזן
 * ידנית", never in its place.
 */
export default function HourCostScreen() {
  return (
    <OwnerOnly>
      <HourCost />
    </OwnerOnly>
  );
}

function currentMonth(): string {
  // The month turns over at midnight in Jerusalem, not in UTC.
  return businessMonthBounds(new Date()).from.slice(0, 7);
}

function shiftMonth(month: string, by: number): string {
  return addMonthsToIsoDate(asBranded<IsoDate>(`${month}-01`), by).slice(0, 7);
}

function HourCost() {
  const { api } = useSession();
  const [month, setMonth] = useState(currentMonth);
  const load = useCallback(() => getTechnicianHourCost(api, { month }), [api, month]);
  const state = useAsync(load, [api, month]);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.hint}>
        מחושבת, לא מוזנת: עלויות צוות השטח בחודש חלקי השעות שבוצעו בפועל — ביקורים שהסתיימו וקריאות
        חירום עם הגעה ועזיבה. לא שעות מתוכננות.
      </Text>
      <TileRow>
        <Button
          label="לחודש הקודם"
          tone="secondary"
          onPress={() => setMonth(shiftMonth(month, -1))}
        />
        <Button label="לחודש הבא" tone="secondary" onPress={() => setMonth(shiftMonth(month, 1))} />
      </TileRow>

      <Loaded state={state} notFound="עלות שעת הטכנאי לא נטענה.">
        {(data) => (
          <>
            <Heading title={`עלות שעת טכנאי · ${formatMonth(data.from)}`} />
            <TileRow>
              <Tile
                label="מחושב"
                value={hourCostHeadline(data.computed, formatMoney)}
                hint={
                  data.computed.status === 'computed'
                    ? hourCostDerivation(data.derivation, formatMoney)
                    : hourCostInsufficientReasons(data.computed.reasons)
                }
              />
              {data.override === null ? null : (
                <Tile
                  label={HOUR_COST_ENTERED_BY_HAND}
                  value={`${formatMoney(data.override.amount)} לשעה`}
                  hint={hourCostOverrideHint(data.override, formatInstant)}
                />
              )}
            </TileRow>

            <Heading title="מאיפה המספר" />
            <Card>
              <Row
                label="עלויות צוות שטח"
                value={`${formatMoney(data.derivation.field_crew_total)} · ${String(data.derivation.field_crew_expense_count)} שורות`}
              />
              <Row
                label="שעות מביקורים שהסתיימו"
                value={`${data.derivation.visit_hours} · ${String(data.derivation.visit_count)} ביקורים`}
              />
              <Row
                label="שעות מקריאות חירום"
                value={`${data.derivation.sos_hours} · ${String(data.derivation.sos_count)} קריאות`}
              />
              <Row label="סך השעות בפועל" value={data.derivation.worked_hours} />
            </Card>
            <Note>
              {`כדי שיוצג מספר נדרשות לפחות ${String(data.thresholds.min_field_crew_expenses)} הוצאות צוות שטח ולפחות ${String(data.thresholds.min_worked_hours)} שעות עבודה בפועל בחודש. מתחת לזה — ${HOUR_COST_NOT_ENOUGH_DATA}.`}
            </Note>

            <EnterFigure
              month={data.month}
              monthLabel={formatMonth(data.from)}
              onDone={state.reload}
            />

            <Heading title="כל מה שהוזן לחודש הזה" />
            {data.overrides.length === 0 ? (
              <Text style={styles.hint}>לא הוזן נתון ידני לחודש הזה.</Text>
            ) : (
              data.overrides.map((row) => (
                <Card key={row.id}>
                  <Row label="סכום לשעה" value={formatMoney(row.amount)} />
                  <Row label="סיבה" value={row.reason} />
                  <Row
                    label="הוזן על ידי"
                    value={`${row.set_by_name} · ${formatInstant(row.set_at)}`}
                  />
                </Card>
              ))
            )}
          </>
        )}
      </Loaded>
    </ScrollView>
  );
}

/**
 * The manual figure, from its row into one sheet (round 2c). The screen's
 * content is unchanged: what is typed stands beside the computed number,
 * marked as typed, never in its place.
 */
function EnterFigure({
  month,
  monthLabel,
  onDone,
}: {
  month: string;
  monthLabel: string;
  onDone: () => void;
}) {
  const { api } = useSession();
  const action = useAction();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');

  const submit = () => {
    action.run(async () => {
      await createHourCostOverride(api, {
        month,
        // A decimal string, exactly as typed. Never parsed into a number here.
        amount: normaliseAmount(amount),
        reason: reason.trim(),
      });
      setAmount('');
      setReason('');
      setOpen(false);
      onDone();
    }, 'הנתון נשמר.');
  };

  return (
    <>
      {action.done === null ? null : <Text style={styles.done}>{action.done}</Text>}
      <ActionRow
        title={`הזנה ידנית ל${monthLabel}`}
        explanation="מוצג ליד המספר המחושב ומסומן כהזנה, לעולם לא במקומו"
        onPress={() => {
          action.clear();
          setOpen(true);
        }}
      />
      <BottomSheet
        visible={open}
        title={`הזנה ידנית ל${monthLabel}`}
        explanation="נתון חדש נוסף לרשימה; הקודמים נשמרים."
        submitLabel="שמירת הנתון"
        cancelLabel="חזרה לעלות השעה"
        busy={action.busy}
        submitDisabled={amount.trim() === '' || reason.trim() === ''}
        onSubmit={submit}
        onClose={() => setOpen(false)}
      >
        <NumberField
          label="סכום לשעה (מספר עשרוני בשקלים)"
          kind="decimal"
          value={amount}
          onChangeText={setAmount}
          editable={!action.busy}
        />
        <Field
          label="סיבה"
          value={reason}
          onChangeText={setReason}
          multiline
          editable={!action.busy}
        />
        {action.error === null ? null : (
          <ErrorPanel message={action.error} reference={action.reference} />
        )}
      </BottomSheet>
    </>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7, lineHeight: 19 },
  done: {
    fontSize: T.body,
    color: palette.successText,
    textAlign: 'right',
  },
});
