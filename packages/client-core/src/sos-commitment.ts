import type { ServiceDay, SosArrivalCommitment } from '@argaman/api-client';

/**
 * The arrival commitment in words, shown before an emergency call is sent
 * (DECISIONS.md section 38, owner's part B.5): the date and hour the three
 * hours start and end, computed by the server for that site at that moment.
 * The same sentences on the web and on the phone.
 */

const DAY_NAMES = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳'] as const;

/** "א׳–ה׳ 07:00–21:00", or "א׳–ה׳, כל שעות היממה" for night coverage. */
export function describeServiceWindow(window: {
  schedule: readonly (ServiceDay | null)[];
  night_coverage: boolean;
}): string {
  const groups: { from: number; to: number; hours: string }[] = [];
  window.schedule.forEach((day, index) => {
    if (day === null) return;
    const hours = window.night_coverage ? 'כל שעות היממה' : `${day.open}–${day.close}`;
    const last = groups[groups.length - 1];
    if (last?.to === index - 1 && last.hours === hours) {
      last.to = index;
    } else {
      groups.push({ from: index, to: index, hours });
    }
  });
  if (groups.length === 0) return 'ללא חלון שירות';
  return groups
    .map((group) => {
      const days =
        group.from === group.to
          ? DAY_NAMES[group.from]!
          : `${DAY_NAMES[group.from]!}–${DAY_NAMES[group.to]!}`;
      return window.night_coverage ? `${days}, ${group.hours}` : `${days} ${group.hours}`;
    })
    .join(' · ');
}

export interface CommitmentText {
  /** The line that matters: when somebody will be there by. */
  headline: string;
  /** Why, when the call waits for the window. */
  detail: string | null;
}

/** What the person opening the call reads before sending it. */
export function commitmentText(
  preview: Pick<
    SosArrivalCommitment,
    'commitment_starts_at' | 'arrival_target_at' | 'opened_inside_window' | 'window'
  >,
  formatInstant: (iso: string) => string,
): CommitmentText {
  if (preview.opened_inside_window) {
    return {
      headline: `אם הקריאה תיפתח עכשיו: הגעה עד ${formatInstant(preview.arrival_target_at)}.`,
      detail: null,
    };
  }
  return {
    headline: `אם הקריאה תיפתח עכשיו: שלוש השעות מתחילות ב־${formatInstant(preview.commitment_starts_at)}, והגעה עד ${formatInstant(preview.arrival_target_at)}.`,
    detail: `הקריאה מתקבלת עכשיו ונשלחת לצוות, אבל נפתחת מחוץ לשעות השירות של הסניף (${describeServiceWindow(preview.window)}), ולכן ההתחייבות מתחילה בפתיחת החלון הבא.`,
  };
}
