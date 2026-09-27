import { describe, expect, it } from 'vitest';

import {
  HOUR_COST_NOT_ENOUGH_DATA,
  hourCostDerivation,
  hourCostHeadline,
  hourCostInsufficientReasons,
  hourCostOverrideHint,
} from './hour-cost.ts';

const money = (value: string) => `₪${value}`;

describe('the technician hour cost on screen', () => {
  it('says where the number comes from', () => {
    expect(
      hourCostDerivation(
        {
          field_crew_total: '10000.00',
          field_crew_expense_count: 5,
          worked_hours: '25.00',
          visit_count: 7,
          visit_hours: '21.00',
          sos_count: 2,
          sos_hours: '4.00',
        },
        money,
      ),
    ).toBe(
      'עלויות צוות שטח ₪10000.00 (5 שורות) ÷ 25.00 שעות מ-7 ביקורים שהסתיימו ו-2 קריאות חירום',
    );
  });

  it('shows a number only when one was computed', () => {
    expect(hourCostHeadline({ status: 'computed', amount: '400.00', reasons: [] }, money)).toBe(
      '₪400.00 לשעה',
    );
    expect(
      hourCostHeadline(
        { status: 'insufficient_data', amount: null, reasons: ['too_few_worked_hours'] },
        money,
      ),
    ).toBe(HOUR_COST_NOT_ENOUGH_DATA);
    expect(HOUR_COST_NOT_ENOUGH_DATA).toBe('אין מספיק נתונים');
  });

  it('names every reason a month is under', () => {
    expect(
      hourCostInsufficientReasons(['too_few_field_crew_expenses', 'too_few_worked_hours']),
    ).toBe(
      'נרשמו פחות מ-5 הוצאות צוות שטח בחודש · פחות מ-20 שעות עבודה בפועל בחודש (ביקורים שהסתיימו וקריאות חירום עם הגעה ועזיבה)',
    );
  });

  it('marks a typed-in figure as an input, with why, who and when', () => {
    expect(
      hourCostOverrideHint(
        {
          id: 'x',
          month: '2026-09',
          amount: '380.00',
          reason: 'לפי רואה החשבון',
          set_by_employee_id: 'e',
          set_by_name: 'בעלים',
          set_at: '2026-09-27T08:00:00Z',
        },
        () => '27.09.2026 11:00',
      ),
    ).toBe('הוזן ידנית · לפי רואה החשבון · בעלים, 27.09.2026 11:00');
  });
});
