/**
 * Reading a plan as a person would say it.
 *
 * `hours_per_visit` is a decimal string, like every other decimal the API
 * returns. It is turned into whole minutes here so the app can say "שעה וחצי"
 * rather than "1.50 שעות" — and the conversion is done on the two integer parts
 * separately rather than by making the whole thing a float, so 1.50 is exactly
 * ninety minutes and not eighty-nine point nine.
 */

const WEEKDAYS = ['ראשון', 'שני', 'שלישי', 'רביעי', 'חמישי', 'שישי', 'שבת'] as const;

/** `1.50` becomes 90. Returns null for anything that is not a decimal. */
export function hoursToMinutes(hours: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(hours);
  if (match === null) return null;

  const whole = Number(match[1]);
  // Two decimal places of an hour: `.5` and `.50` are both thirty minutes.
  const fraction = Number((match[2] ?? '0').padEnd(2, '0'));
  return whole * 60 + Math.round((fraction * 60) / 100);
}

/** `0` is Sunday, matching the API and the recurring-pattern column. */
export function weekdayName(dayOfWeek: number): string {
  return WEEKDAYS[dayOfWeek] ?? '';
}
