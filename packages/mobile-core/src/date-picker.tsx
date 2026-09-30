import { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { ChevronLeft, ChevronRight } from 'lucide-react-native';

import { palette } from '@argaman/design-tokens';

import {
  HEBREW_WEEKDAYS,
  PICKER_HOURS,
  PICKER_MINUTES,
  displayIsoDate,
  initialCursor,
  isHhMm,
  isIsoDate,
  isoInBounds,
  isoOf,
  monthGrid,
  monthTitle,
  nearestMinuteStep,
  shiftMonth,
  splitHhMm,
} from './date-picker-core.ts';
import { entityUiStyles } from './entity-ui-styles.ts';
import { BottomSheet, PickerBox } from './entity-ui.tsx';
import { useUiProfile } from './ui.tsx';

/**
 * The app's own date and time pickers (round 2c principle 11): a light
 * bottom sheet in the design tokens, Hebrew from right to left, the week
 * headed א׳–ש׳ with Sunday on the right, the chosen day in the primary
 * blue, and buttons named for what they do. The system's picker dialog is
 * banned outside this file (tests/unit/app-date-picker.test.ts) — and not
 * used inside it either.
 *
 * Nothing changes hands until the confirm button: tapping a day or an hour
 * only stages it, so a slipped finger costs nothing.
 */

function useStyles() {
  const profile = useUiProfile();
  return useMemo(() => entityUiStyles(profile), [profile]);
}

/**
 * A date, chosen from the app's own calendar sheet. `value` is `YYYY-MM-DD`
 * or ''. `clearable` offers "ניקוי" under a chosen date — for a filter,
 * where empty means "all" — so a date once picked can be taken back.
 */
export function DateField({
  label,
  value,
  onChange,
  placeholder = 'בחרו תאריך',
  minimumDate,
  maximumDate,
  clearable = false,
  editable = true,
  error,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  /** `YYYY-MM-DD` bounds, when the rule has one (a plan's start, say). */
  minimumDate?: string;
  maximumDate?: string;
  clearable?: boolean;
  editable?: boolean;
  error?: string | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <PickerBox
        label={label}
        shown={isIsoDate(value) ? displayIsoDate(value) : null}
        placeholder={placeholder}
        error={error}
        editable={editable}
        onOpen={() => {
          setOpen(true);
        }}
        onClear={
          clearable
            ? () => {
                onChange('');
              }
            : undefined
        }
      />
      <DatePickerSheet
        visible={open}
        label={label}
        value={value}
        minimumDate={minimumDate}
        maximumDate={maximumDate}
        onConfirm={(iso) => {
          setOpen(false);
          onChange(iso);
        }}
        onClose={() => {
          setOpen(false);
        }}
      />
    </>
  );
}

/** An hour of the day, from the app's own time sheet, 24-hour. `value` is `HH:MM` or ''. */
export function TimeField({
  label,
  value,
  onChange,
  placeholder = 'בחרו שעה',
  editable = true,
  error,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  editable?: boolean;
  error?: string | null;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <PickerBox
        label={label}
        shown={isHhMm(value) ? value : null}
        placeholder={placeholder}
        error={error}
        editable={editable}
        onOpen={() => {
          setOpen(true);
        }}
      />
      <TimePickerSheet
        visible={open}
        label={label}
        value={value}
        onConfirm={(hhmm) => {
          setOpen(false);
          onChange(hhmm);
        }}
        onClose={() => {
          setOpen(false);
        }}
      />
    </>
  );
}

export function DatePickerSheet({
  visible,
  label,
  value,
  onConfirm,
  onClose,
  minimumDate,
  maximumDate,
}: {
  visible: boolean;
  /** The field's own label — the sheet is titled by it. */
  label: string;
  /** `YYYY-MM-DD` or ''. */
  value: string;
  onConfirm: (iso: string) => void;
  onClose: () => void;
  minimumDate?: string | undefined;
  maximumDate?: string | undefined;
}) {
  const s = useStyles();
  const [staged, setStaged] = useState<string | null>(isIsoDate(value) ? value : null);
  const [cursor, setCursor] = useState(() =>
    initialCursor(value, new Date(), minimumDate, maximumDate),
  );

  // Reopening starts from the field's current value, not last time's browsing.
  useEffect(() => {
    if (!visible) return;
    setStaged(isIsoDate(value) ? value : null);
    setCursor(initialCursor(value, new Date(), minimumDate, maximumDate));
  }, [visible, value, minimumDate, maximumDate]);

  const weeks = monthGrid(cursor);

  return (
    <BottomSheet
      visible={visible}
      title={label}
      explanation="התאריך נשמר רק בלחיצה על ״בחירת התאריך״."
      submitLabel="בחירת התאריך"
      cancelLabel="ביטול"
      submitDisabled={staged === null}
      onSubmit={() => {
        if (staged !== null) onConfirm(staged);
      }}
      onClose={onClose}
    >
      <View style={s.datePicker.nav}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="החודש הקודם"
          onPress={() => {
            setCursor((current) => shiftMonth(current, -1));
          }}
          style={s.datePicker.navButton}
        >
          <ChevronRight color={palette.blueDeep} size={20} />
        </Pressable>
        <Text style={s.datePicker.monthTitle} accessibilityRole="header">
          {monthTitle(cursor)}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="החודש הבא"
          onPress={() => {
            setCursor((current) => shiftMonth(current, 1));
          }}
          style={s.datePicker.navButton}
        >
          <ChevronLeft color={palette.blueDeep} size={20} />
        </Pressable>
      </View>
      <View style={s.datePicker.grid}>
        <View style={s.datePicker.week}>
          {HEBREW_WEEKDAYS.map((day) => (
            <Text key={day} style={s.datePicker.weekday}>
              {day}
            </Text>
          ))}
        </View>
        {weeks.map((week, weekIndex) => (
          <View key={weekIndex} style={s.datePicker.week}>
            {week.map((day, dayIndex) => {
              if (day === null) return <View key={dayIndex} style={s.datePicker.day} />;
              const iso = isoOf(cursor.year, cursor.month, day);
              const allowed = isoInBounds(iso, minimumDate, maximumDate);
              const selected = staged === iso;
              return (
                <Pressable
                  key={dayIndex}
                  accessibilityRole="button"
                  accessibilityLabel={`${String(day)} ${monthTitle(cursor)}`}
                  accessibilityState={{ selected, disabled: !allowed }}
                  disabled={!allowed}
                  onPress={() => {
                    setStaged(iso);
                  }}
                  style={[
                    s.datePicker.day,
                    selected ? s.datePicker.daySelected : null,
                    allowed ? null : s.datePicker.dayDisabled,
                  ]}
                >
                  <Text
                    style={[s.datePicker.dayText, selected ? s.datePicker.dayTextSelected : null]}
                  >
                    {day}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
    </BottomSheet>
  );
}

export function TimePickerSheet({
  visible,
  label,
  value,
  onConfirm,
  onClose,
}: {
  visible: boolean;
  label: string;
  /** `HH:MM` or ''. */
  value: string;
  onConfirm: (hhmm: string) => void;
  onClose: () => void;
}) {
  const s = useStyles();
  const initial = splitHhMm(value, '08:00');
  const [hour, setHour] = useState(initial.hour);
  const [minute, setMinute] = useState(nearestMinuteStep(initial.minute));

  useEffect(() => {
    if (!visible) return;
    const parts = splitHhMm(value, '08:00');
    setHour(parts.hour);
    setMinute(nearestMinuteStep(parts.minute));
  }, [visible, value]);

  return (
    <BottomSheet
      visible={visible}
      title={label}
      explanation="השעה נשמרת רק בלחיצה על ״בחירת השעה״."
      submitLabel="בחירת השעה"
      cancelLabel="ביטול"
      onSubmit={() => {
        onConfirm(`${hour}:${minute}`);
      }}
      onClose={onClose}
    >
      <Text style={s.datePicker.timeSection}>שעה</Text>
      <ScrollView style={s.closedSelect.list}>
        <View style={s.datePicker.timeGrid}>
          {PICKER_HOURS.map((option) => {
            const selected = option === hour;
            return (
              <Pressable
                key={option}
                accessibilityRole="button"
                accessibilityLabel={`שעה ${option}`}
                accessibilityState={{ selected }}
                onPress={() => {
                  setHour(option);
                }}
                style={[s.datePicker.timeCell, selected ? s.datePicker.timeCellSelected : null]}
              >
                <Text
                  style={[s.datePicker.timeText, selected ? s.datePicker.timeTextSelected : null]}
                >
                  {option}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={s.datePicker.timeSection}>דקות</Text>
        <View style={s.datePicker.timeGrid}>
          {PICKER_MINUTES.map((option) => {
            const selected = option === minute;
            return (
              <Pressable
                key={option}
                accessibilityRole="button"
                accessibilityLabel={`דקה ${option}`}
                accessibilityState={{ selected }}
                onPress={() => {
                  setMinute(option);
                }}
                style={[s.datePicker.timeCell, selected ? s.datePicker.timeCellSelected : null]}
              >
                <Text
                  style={[s.datePicker.timeText, selected ? s.datePicker.timeTextSelected : null]}
                >
                  {option}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
    </BottomSheet>
  );
}
