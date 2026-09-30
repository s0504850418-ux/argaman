/**
 * The in-app date picker's arithmetic (round 2c principle 11), free of React
 * Native so a Node test can hold the grid without a native runtime.
 *
 * The app's own picker replaced the system dialog: a light bottom sheet in
 * the design tokens, Hebrew, right to left, Sunday on the right. Everything
 * here speaks the same wire formats the fields always used — `YYYY-MM-DD`
 * and `HH:MM` — so no screen's submit changed, only how the value is chosen.
 */

export const HEBREW_MONTHS = [
  'ינואר',
  'פברואר',
  'מרץ',
  'אפריל',
  'מאי',
  'יוני',
  'יולי',
  'אוגוסט',
  'ספטמבר',
  'אוקטובר',
  'נובמבר',
  'דצמבר',
] as const;

/** Sunday first — the rightmost column of a right-to-left week. */
export const HEBREW_WEEKDAYS = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'] as const;

export interface MonthCursor {
  year: number;
  /** 0–11, as Date counts. */
  month: number;
}

export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

export function isoOf(year: number, month: number, day: number): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${String(year)}-${pad(month + 1)}-${pad(day)}`;
}

export function cursorOfIso(iso: string): MonthCursor {
  const [year, month] = iso.split('-').map(Number) as [number, number, number];
  return { year, month: month - 1 };
}

export function monthTitle(cursor: MonthCursor): string {
  return `${HEBREW_MONTHS[cursor.month] ?? ''} ${String(cursor.year)}`;
}

export function shiftMonth(cursor: MonthCursor, delta: 1 | -1): MonthCursor {
  const shifted = new Date(cursor.year, cursor.month + delta, 1);
  return { year: shifted.getFullYear(), month: shifted.getMonth() };
}

/**
 * The month as rows of seven, Sunday first, `null` where the month has no
 * day. Rendered with `row-reverse`, Sunday lands on the right.
 */
export function monthGrid(cursor: MonthCursor): (number | null)[][] {
  const first = new Date(cursor.year, cursor.month, 1);
  const daysInMonth = new Date(cursor.year, cursor.month + 1, 0).getDate();
  const leading = first.getDay();

  const cells: (number | null)[] = [
    ...Array.from({ length: leading }, () => null),
    ...Array.from({ length: daysInMonth }, (_, index) => index + 1),
  ];
  while (cells.length % 7 !== 0) cells.push(null);

  const weeks: (number | null)[][] = [];
  for (let start = 0; start < cells.length; start += 7) {
    weeks.push(cells.slice(start, start + 7));
  }
  return weeks;
}

/** ISO dates compare as strings; missing bounds allow everything. */
export function isoInBounds(iso: string, minimum?: string, maximum?: string): boolean {
  if (minimum !== undefined && isIsoDate(minimum) && iso < minimum) return false;
  if (maximum !== undefined && isIsoDate(maximum) && iso > maximum) return false;
  return true;
}

/**
 * The month the sheet opens on: the chosen date's, otherwise today's,
 * nudged inside the bounds so the person is not shown a month with every
 * day refused.
 */
export function initialCursor(
  value: string,
  today: Date,
  minimum?: string,
  maximum?: string,
): MonthCursor {
  if (isIsoDate(value)) return cursorOfIso(value);
  const todayIso = isoOf(today.getFullYear(), today.getMonth(), today.getDate());
  if (minimum !== undefined && isIsoDate(minimum) && todayIso < minimum) {
    return cursorOfIso(minimum);
  }
  if (maximum !== undefined && isIsoDate(maximum) && todayIso > maximum) {
    return cursorOfIso(maximum);
  }
  return { year: today.getFullYear(), month: today.getMonth() };
}

/** DD/MM/YYYY, the way the rest of the app shows a date. */
export function displayIsoDate(iso: string): string {
  const [year, month, day] = iso.split('-');
  return `${day ?? ''}/${month ?? ''}/${year ?? ''}`;
}

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

export function isHhMm(value: string): boolean {
  return /^\d{2}:\d{2}$/.test(value);
}

export const PICKER_HOURS = Array.from({ length: 24 }, (_, hour) =>
  String(hour).padStart(2, '0'),
) as readonly string[];

/** Five-minute steps: fine enough for a visit window, small enough to tap. */
export const PICKER_MINUTES = Array.from({ length: 12 }, (_, step) =>
  String(step * 5).padStart(2, '0'),
) as readonly string[];

export function splitHhMm(value: string, fallback: string): { hour: string; minute: string } {
  const parts = (isHhMm(value) ? value : fallback).split(':') as [string, string];
  return { hour: parts[0], minute: parts[1] };
}

/**
 * A minute typed or stored off the five-minute steps (08:32, say) still has
 * to light up something: it is shown on its nearest step until confirmed.
 */
export function nearestMinuteStep(minute: string): string {
  const value = Number(minute);
  if (Number.isNaN(value)) return '00';
  const stepped = Math.min(55, Math.round(value / 5) * 5);
  return String(stepped).padStart(2, '0');
}
