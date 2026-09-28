import { describe, expect, it } from 'vitest';

import {
  DEFAULT_TICKET_WHEN,
  SOS_FEE_TERMS,
  TICKET_WHEN_OPTIONS,
  sosDescriptionFromTicket,
  sosFeeNotice,
} from './sos-fee-notice.ts';

const formatMoney = (value: string) => `₪${value}`;

describe('the emergency call fee warning (round 2a item 2)', () => {
  it('gives management the rate that will be billed: the contract first', () => {
    const notice = sosFeeNotice({ planRate: '250.00', contractRate: '500.00', formatMoney });
    expect(notice.lines[0]).toBe('לפי תנאי החוזה של הסניף: ₪500.00 לפני מע״מ.');
    expect(notice.lines[1]).toBe(SOS_FEE_TERMS);
  });

  it('gives management the plan rate when the contract sets none', () => {
    const notice = sosFeeNotice({ planRate: '250.00', contractRate: null, formatMoney });
    expect(notice.lines[0]).toBe('לפי המסלול של הסניף: ₪250.00 לפני מע״מ.');
  });

  it('tells the office and the account owner the plan rate, and that a contract rate comes first', () => {
    const notice = sosFeeNotice({ planRate: '400.00', formatMoney });
    expect(notice.lines[0]).toContain('₪400.00');
    expect(notice.lines[0]).toContain('תעריף מוסכם בחוזה הסניף, אם נקבע, קודם לו.');
  });

  it('tells a site employee a fee applies, with no figure', () => {
    const notice = sosFeeNotice({ formatMoney });
    expect(notice.lines[0]).toBe('בתשלום לפי המסלול של הסניף.');
    expect(notice.lines.join(' ')).not.toMatch(/\d/);
  });

  it('says so when the plan sets no rate', () => {
    expect(sosFeeNotice({ planRate: null, formatMoney }).lines[0]).toContain('לא נקבע');
  });

  it('always says the fee includes the first hour and the rest is by the actual time', () => {
    expect(SOS_FEE_TERMS).toContain('הכוללים את שעת העבודה הראשונה');
    expect(SOS_FEE_TERMS).toContain('לפי הזמן בפועל');
  });
});

describe('the "מתי" field', () => {
  it('has exactly two choices, the next visit first and by default', () => {
    expect(TICKET_WHEN_OPTIONS.map((option) => option.label)).toEqual([
      'בביקור הקרוב',
      'היום — קריאת חירום',
    ]);
    expect(DEFAULT_TICKET_WHEN).toBe('next_visit');
  });

  it('carries what was typed into the emergency call', () => {
    expect(sosDescriptionFromTicket(' נזילה ', ' מתחת לכיור ')).toBe('נזילה — מתחת לכיור');
    expect(sosDescriptionFromTicket('נזילה', '')).toBe('נזילה');
  });
});
