import { describe, expect, it } from 'vitest';

import { commitmentText, describeServiceWindow } from './sos-commitment.ts';

const DEFAULT = [
  { open: '07:00', close: '21:00' },
  { open: '07:00', close: '21:00' },
  { open: '07:00', close: '21:00' },
  { open: '07:00', close: '21:00' },
  { open: '07:00', close: '21:00' },
  null,
  null,
];

describe('the service window in words', () => {
  it('groups the working days', () => {
    expect(describeServiceWindow({ schedule: DEFAULT, night_coverage: false })).toBe(
      'א׳–ה׳ 07:00–21:00',
    );
  });

  it('says night coverage plainly', () => {
    expect(describeServiceWindow({ schedule: DEFAULT, night_coverage: true })).toBe(
      'א׳–ה׳, כל שעות היממה',
    );
  });

  it('keeps an opened Saturday apart', () => {
    expect(
      describeServiceWindow({
        schedule: [...DEFAULT.slice(0, 6), { open: '20:00', close: '23:00' }],
        night_coverage: false,
      }),
    ).toBe('א׳–ה׳ 07:00–21:00 · ש׳ 20:00–23:00');
  });
});

describe('the commitment before sending', () => {
  const format = (iso: string) => iso.slice(11, 16);

  it('gives the arrival time when the call starts the clock at once', () => {
    const text = commitmentText(
      {
        commitment_starts_at: '2026-09-10T06:00:00.000Z',
        arrival_target_at: '2026-09-10T09:00:00.000Z',
        opened_inside_window: true,
        window: { source: 'default', night_coverage: false, schedule: DEFAULT },
      },
      format,
    );
    expect(text).toEqual({ headline: 'אם הקריאה תיפתח עכשיו: הגעה עד 09:00.', detail: null });
  });

  it('says when the three hours start, and why, outside the window', () => {
    const text = commitmentText(
      {
        commitment_starts_at: '2026-09-13T04:00:00.000Z',
        arrival_target_at: '2026-09-13T07:00:00.000Z',
        opened_inside_window: false,
        window: { source: 'default', night_coverage: false, schedule: DEFAULT },
      },
      format,
    );
    expect(text.headline).toContain('מתחילות ב־04:00');
    expect(text.detail).toContain('מחוץ לשעות השירות של הסניף (א׳–ה׳ 07:00–21:00)');
  });
});
