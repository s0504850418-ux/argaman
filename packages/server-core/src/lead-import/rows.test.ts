import { describe, expect, it } from 'vitest';

import { parseCsv } from '../workbook/csv.ts';
import { normaliseTimestamp, readActivityRows, readLeadRows } from './rows.ts';

/**
 * The row reader refuses rather than guesses.
 *
 * Every case here is a way an export can be subtly wrong, and the assertion
 * is that the reader names the row and the column instead of importing an
 * interpretation. The database-backed suite covers what happens next; this
 * file covers what never reaches it.
 */

const LEAD_HEADER =
  'external_id,business_name,contact_name,phone,email,address,service_area,source,stage,owner_email,notes,next_follow_up_at,lost_reason,won_at,lost_at,created_at,updated_at';

function leads(...lines: string[]): ReturnType<typeof readLeadRows> {
  return readLeadRows(parseCsv([LEAD_HEADER, ...lines].join('\n')));
}

describe('timestamps', () => {
  it('accepts ISO 8601 with an offset and normalises it to UTC', () => {
    expect(normaliseTimestamp('2026-03-01T09:30:00+02:00')).toBe('2026-03-01T07:30:00.000Z');
    expect(normaliseTimestamp('2026-03-01T07:30Z')).toBe('2026-03-01T07:30:00.000Z');
  });

  it('refuses a bare date, a time with no zone, and a slashed date', () => {
    // Each of these means a different instant depending on who exported it.
    expect(normaliseTimestamp('2026-03-01')).toBeNull();
    expect(normaliseTimestamp('2026-03-01T09:30:00')).toBeNull();
    expect(normaliseTimestamp('01/03/2026 09:30')).toBeNull();
    expect(normaliseTimestamp('2026-13-01T00:00:00Z')).toBeNull();
  });
});

describe('the leads file', () => {
  it('reads a complete row, trimming and normalising as it goes', () => {
    const result = leads(
      'rec1, מאפיית הבוקר ,דנה,052-5551234, dana@example.com ,רחוב 1,מרכז,phone,contacted, Owner@Argaman.co.il ,הערה,2026-09-20T09:00:00+03:00,,,,2026-09-01T08:00:00Z,2026-09-02T08:00:00Z',
    );

    expect(result.errors).toEqual([]);
    expect(result.rows).toHaveLength(1);
    const row = result.rows[0]!;
    expect(row.row).toBe(2);
    expect(row.businessName).toBe('מאפיית הבוקר');
    expect(row.email).toBe('dana@example.com');
    expect(row.ownerEmail).toBe('owner@argaman.co.il');
    expect(row.nextFollowUpAt).toBe('2026-09-20T06:00:00.000Z');
    expect(row.createdAt).toBe('2026-09-01T08:00:00.000Z');
  });

  it('needs only the four required columns', () => {
    const result = readLeadRows(
      parseCsv('external_id,business_name,source,stage\nrec1,מסעדה,referral,new'),
    );

    expect(result.errors).toEqual([]);
    expect(result.rows[0]?.contactName).toBeNull();
    expect(result.rows[0]?.stage).toBe('new');
  });

  it('refuses a column that is not part of the contract, at the header', () => {
    const result = readLeadRows(
      parseCsv('external_id,business_name,source,stage,airtable_url\nrec1,מסעדה,referral,new,x'),
    );

    expect(result.rows).toEqual([]);
    expect(result.errors).toEqual([
      expect.objectContaining({ row: 1, column: 'airtable_url', code: 'UNKNOWN_COLUMN' }),
    ]);
  });

  it('refuses a missing required column', () => {
    const result = readLeadRows(parseCsv('external_id,business_name,source\nrec1,מסעדה,referral'));

    expect(result.errors).toEqual([
      expect.objectContaining({ row: 1, column: 'stage', code: 'MISSING_COLUMN' }),
    ]);
  });

  it('names every wrong cell on a row rather than stopping at the first', () => {
    const result = leads('rec1,,,,not-an-email,,,fax,maybe,,,,,,,,');

    const codes = result.errors.map((error) => `${error.column}:${error.code}`);
    expect(codes).toEqual(
      expect.arrayContaining([
        'business_name:REQUIRED',
        'email:INVALID_EMAIL',
        'source:INVALID_SOURCE',
        'stage:INVALID_STAGE',
      ]),
    );
    expect(result.rows).toEqual([]);
  });

  it('does not coerce a source or a stage it does not know', () => {
    const result = leads('rec1,מסעדה,,,,,,Phone,New,,,,,,,,');

    // Case matters: the enum values are the contract, not a suggestion.
    expect(result.errors.map((error) => error.code)).toEqual(['INVALID_SOURCE', 'INVALID_STAGE']);
  });

  it('requires a reason and a date for a lost lead, and a date for a won one', () => {
    const result = leads('rec1,מסעדה,,,,,,phone,lost,,,,,,,,', 'rec2,מסעדה,,,,,,phone,won,,,,,,,,');

    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ row: 2, column: 'lost_reason', code: 'REQUIRED' }),
        expect.objectContaining({ row: 2, column: 'lost_at', code: 'REQUIRED' }),
        expect.objectContaining({ row: 3, column: 'won_at', code: 'REQUIRED' }),
      ]),
    );
  });

  it('refuses an outcome date on a lead that has no outcome', () => {
    const result = leads('rec1,מסעדה,,,,,,phone,contacted,,,,,2026-09-01T00:00:00Z,,,');

    expect(result.errors).toEqual([
      expect.objectContaining({ row: 2, column: 'stage', code: 'INCONSISTENT_OUTCOME' }),
    ]);
  });

  it('refuses an update or an outcome dated before the lead was created', () => {
    const result = leads(
      'rec1,מסעדה,,,,,,phone,won,,,,,2026-01-01T00:00:00Z,,2026-06-01T00:00:00Z,2025-12-31T00:00:00Z',
    );

    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ column: 'won_at', code: 'BEFORE_CREATED' }),
        expect.objectContaining({ column: 'updated_at', code: 'BEFORE_CREATED' }),
      ]),
    );
  });

  it('refuses the second appearance of an external id and keeps the first', () => {
    const result = leads(
      'rec1,מסעדה א,,,,,,phone,new,,,,,,,,',
      'rec1,מסעדה ב,,,,,,phone,new,,,,,,,,',
    );

    expect(result.rows.map((row) => row.businessName)).toEqual(['מסעדה א']);
    expect(result.errors).toEqual([
      expect.objectContaining({ row: 3, column: 'external_id', code: 'DUPLICATE_IN_FILE' }),
    ]);
  });

  it('skips a wholly blank line and keeps the row numbers honest', () => {
    const result = leads('', 'rec1,מסעדה,,,,,,phone,new,,,,,,,,');

    expect(result.rows[0]?.row).toBe(3);
  });
});

describe('the activities file', () => {
  const HEADER = 'external_id,lead_external_id,activity_type,body,occurred_at,actor_email';

  function activities(...lines: string[]): ReturnType<typeof readActivityRows> {
    return readActivityRows(parseCsv([HEADER, ...lines].join('\n')));
  }

  it('reads a note with its author and moment', () => {
    const result = activities(
      'act1,rec1,note_added,"שיחה, נחזור מחר",2026-09-01T10:00:00+03:00,Dana@Argaman.co.il',
    );

    expect(result.errors).toEqual([]);
    expect(result.rows[0]).toMatchObject({
      externalId: 'act1',
      leadExternalId: 'rec1',
      activityType: 'note_added',
      body: 'שיחה, נחזור מחר',
      occurredAt: '2026-09-01T07:00:00.000Z',
      actorEmail: 'dana@argaman.co.il',
    });
  });

  it('refuses the two activity types only the system may write', () => {
    const result = activities(
      'act1,rec1,created,,2026-09-01T10:00:00Z,',
      'act2,rec1,converted,,2026-09-01T10:00:00Z,',
    );

    expect(result.errors.map((error) => error.code)).toEqual([
      'INVALID_ACTIVITY_TYPE',
      'INVALID_ACTIVITY_TYPE',
    ]);
  });

  it('requires a body for a note and a moment for everything', () => {
    const result = activities('act1,rec1,note_added,,,');

    expect(result.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ column: 'body', code: 'REQUIRED' }),
        expect.objectContaining({ column: 'occurred_at', code: 'REQUIRED' }),
      ]),
    );
  });
});
