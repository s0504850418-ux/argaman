import { describe, expect, it } from 'vitest';

import { periodOfRow, versionStatusOn } from '@argaman/business-rules';

import {
  dottedDate,
  upcomingVersionLine,
  versionEndLabel,
  versionPeriodLabel,
  versionStatusLabel,
} from './versions.ts';

/**
 * The wording every screen uses for a dated version (release-gates round,
 * 2026-09-27). The status comes from the server; this is only its name.
 */

const OLD = { valid_from: '2026-03-01', valid_to: '2026-10-01' };
const NEW = { valid_from: '2026-10-01', valid_to: null };

describe('the status beside a version', () => {
  it('names the three statuses the owner asked for', () => {
    expect(versionStatusLabel({ status: 'in_effect', valid_from: '2026-03-01' })).toBe('בתוקף כעת');
    expect(versionStatusLabel({ status: 'upcoming', valid_from: '2026-10-01' })).toBe(
      'עתידית — מתחילה ב-01.10.2026',
    );
    expect(versionStatusLabel({ status: 'ended', valid_from: '2026-03-01' })).toBe('הסתיימה');
  });

  it('on 27.09 calls the September plan current and the October one upcoming — never by valid_to', () => {
    // The open-ended row is the upcoming one; the label follows the rule's
    // status, not the null end date.
    const label = (row: { valid_from: string; valid_to: string | null }, day: string) =>
      versionStatusLabel({
        status: versionStatusOn(periodOfRow(row), day),
        valid_from: row.valid_from,
      });
    expect(label(OLD, '2026-09-27')).toBe('בתוקף כעת');
    expect(label(NEW, '2026-09-27')).toBe('עתידית — מתחילה ב-01.10.2026');
    expect(label(OLD, '2026-10-01')).toBe('הסתיימה');
    expect(label(NEW, '2026-10-01')).toBe('בתוקף כעת');
  });
});

describe('dates and periods', () => {
  it('writes a business date as DD.MM.YYYY without parsing it', () => {
    expect(dottedDate('2026-10-01')).toBe('01.10.2026');
    expect(dottedDate('not a date')).toBe('not a date');
  });

  it('says an open-ended version has no end, rather than "today"', () => {
    expect(versionEndLabel(NEW)).toBe('ללא תאריך סיום');
    expect(versionEndLabel(OLD)).toBe('01.10.2026');
    expect(versionPeriodLabel(NEW)).toBe('מ-01.10.2026');
    expect(versionPeriodLabel(OLD)).toBe('01.03.2026 – 01.10.2026');
  });

  it('announces the next version under the one in force', () => {
    expect(upcomingVersionLine(NEW, 'plan')).toBe('מסלול חדש ייכנס לתוקף ב-01.10.2026');
    expect(upcomingVersionLine(NEW, 'terms')).toBe('תנאי חוזה חדשים ייכנסו לתוקף ב-01.10.2026');
    expect(upcomingVersionLine(NEW, 'payment_terms')).toBe(
      'תנאי תשלום חדשים ייכנסו לתוקף ב-01.10.2026',
    );
  });
});
