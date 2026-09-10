import { describe, expect, it } from 'vitest';

import {
  FOLLOW_UP_BUCKET_LABELS,
  emailHref,
  followUpPresets,
  followUpTone,
  localInputToInstant,
  telephoneHref,
  whatsAppHref,
} from '../../apps/admin-web/src/lib/crm.ts';

/**
 * The small amount of arithmetic the CRM screens do.
 *
 * All of it runs on the server, in the business timezone, from the server's
 * clock — which matters more here than anywhere else in the interface. "Tomorrow
 * at nine" typed by somebody in the office has to mean nine in Jerusalem, and a
 * follow-up that lands three hours out is a customer nobody rang.
 */

describe('reaching the person', () => {
  it('builds a telephone link from a number written any usual way', () => {
    expect(telephoneHref('052-555-1234')).toBe('tel:0525551234');
    expect(telephoneHref('+972 52 555 1234')).toBe('tel:+972525551234');
  });

  it('builds nothing rather than a link that dials the wrong person', () => {
    expect(telephoneHref(null)).toBeNull();
    expect(telephoneHref('שלוחה 4')).toBeNull();
  });

  it('sends WhatsApp to the international form of the same number', () => {
    expect(whatsAppHref('052-555-1234')).toBe('https://wa.me/972525551234');
  });

  it('builds an e-mail link, or none', () => {
    expect(emailHref('ronit@example.test')).toBe('mailto:ronit@example.test');
    expect(emailHref('  ')).toBeNull();
    expect(emailHref(null)).toBeNull();
  });
});

describe('the follow-up presets', () => {
  // Ten in the morning, Jerusalem time, on Tuesday the fifteenth.
  const NOW = new Date('2026-09-15T07:00:00.000Z');

  it('offers later today, tomorrow morning and next week', () => {
    const presets = followUpPresets(NOW);

    expect(presets.map((preset) => preset.key)).toEqual(['today', 'tomorrow', 'next_week']);
  });

  it('reads the hours in the business timezone, not in UTC', () => {
    const [today, tomorrow, nextWeek] = followUpPresets(NOW);

    // 16:00 local on the 15th of September is 13:00 UTC, Israel being three
    // hours ahead in summer. A preset built in UTC would fire at seven in the
    // evening.
    expect(today?.at).toBe('2026-09-15T13:00:00.000Z');
    expect(tomorrow?.at).toBe('2026-09-16T06:00:00.000Z');
    expect(nextWeek?.at).toBe('2026-09-22T06:00:00.000Z');
  });
});

describe('a typed date', () => {
  it('is read as a wall clock in Jerusalem', () => {
    // The input hands back a value with no zone at all. Reading it with
    // `new Date()` would attach the server's zone, which in production is UTC.
    expect(localInputToInstant('2026-09-20T09:00')).toBe('2026-09-20T06:00:00.000Z');
  });

  it('handles a value that carries seconds as well', () => {
    expect(localInputToInstant('2026-09-20T09:30:00')).toBe('2026-09-20T06:30:00.000Z');
  });

  it('gives nothing for anything that is not a date, rather than 1970', () => {
    expect(localInputToInstant(null)).toBeNull();
    expect(localInputToInstant('')).toBeNull();
    expect(localInputToInstant('20/09/2026')).toBeNull();
  });
});

describe('how a follow-up reads on screen', () => {
  it('escalates from scheduled to today to overdue', () => {
    expect(followUpTone('scheduled')).toBe('neutral');
    expect(followUpTone('today')).toBe('warning');
    expect(followUpTone('overdue')).toBe('danger');
  });

  it('names every bucket the API can return', () => {
    for (const bucket of ['none', 'overdue', 'today', 'scheduled']) {
      expect(FOLLOW_UP_BUCKET_LABELS[bucket]).toBeDefined();
    }
  });
});
