import { describe, expect, it } from 'vitest';

import {
  UnsupportedWorkbookError,
  normaliseAmount,
  normaliseDate,
  parseCsv,
  parseWorkbook,
  parseXlsx,
  readExpenseSheet,
} from '@argaman/server-core';

import { buildXlsx, buildZip, isoDateToExcelSerial } from '../helpers/xlsx-writer.ts';

/**
 * Reading a spreadsheet of money.
 *
 * Every case here is about the same failure: a value landing in the wrong
 * column, or a cell being read as something it is not. Both produce an import
 * that looks like it worked and is wrong, which is the worst kind, so the
 * parser is tested against a real workbook and the validator is tested for
 * what it refuses rather than what it accepts.
 */

const CATEGORIES = {
  byName: new Map([
    ['שכירות', 'cat-rent'],
    ['fuel', 'cat-fuel'],
  ]),
};

describe('parseCsv', () => {
  it('reads a plain sheet', () => {
    expect(parseCsv('a,b\n1,2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('keeps a comma inside a quoted field', () => {
    // The failure this prevents: every later column shifting one to the left.
    expect(parseCsv('desc,amount\n"fuel, diesel",100')).toEqual([
      ['desc', 'amount'],
      ['fuel, diesel', '100'],
    ]);
  });

  it('keeps a line break inside a quoted field', () => {
    expect(parseCsv('a\n"one\ntwo"')).toEqual([['a'], ['one\ntwo']]);
  });

  it('reads a doubled quote as one literal quote', () => {
    expect(parseCsv('a\n"say ""hi"""')).toEqual([['a'], ['say "hi"']]);
  });

  it('handles CRLF the way a Windows export writes it', () => {
    expect(parseCsv('a,b\r\n1,2\r\n')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('strips the byte-order mark Excel puts at the front', () => {
    expect(parseCsv('﻿category,amount\nfuel,10')[0]).toEqual(['category', 'amount']);
  });

  it('does not invent a row for a trailing newline', () => {
    expect(parseCsv('a\n1\n')).toHaveLength(2);
  });

  it('reads an empty file as no rows at all', () => {
    expect(parseCsv('')).toEqual([]);
  });
});

describe('parseXlsx', () => {
  it('reads a workbook built the way Excel builds one', async () => {
    const bytes = await buildXlsx([
      ['category', 'date', 'amount'],
      ['fuel', 45000, 120.5],
    ]);

    const sheet = await parseXlsx(bytes);

    expect(sheet.rows[0]).toEqual(['category', 'date', 'amount']);
    expect(sheet.rows[1]).toEqual(['fuel', '45000', '120.5']);
  });

  it('leaves a hole where an empty cell was omitted', async () => {
    // Excel writes no <c> at all for an empty cell. Reading positionally would
    // slide the amount into the date column.
    const bytes = await buildXlsx([
      ['category', 'description', 'amount'],
      ['fuel', null, 120.5],
    ]);

    const sheet = await parseXlsx(bytes);

    expect(sheet.rows[1]).toEqual(['fuel', '', '120.5']);
  });

  it('resolves shared strings, including one used twice', async () => {
    const bytes = await buildXlsx([
      ['category', 'note'],
      ['fuel', 'fuel'],
    ]);

    const sheet = await parseXlsx(bytes);

    expect(sheet.rows[1]).toEqual(['fuel', 'fuel']);
  });

  it('reads Hebrew and escaped characters back unchanged', async () => {
    const bytes = await buildXlsx([['קטגוריה'], ['דלק & שמן <חורף>']]);

    const sheet = await parseXlsx(bytes);

    expect(sheet.rows[1]).toEqual(['דלק & שמן <חורף>']);
  });

  it('refuses something that is not a ZIP at all', async () => {
    const notAWorkbook = new TextEncoder().encode('this is not a spreadsheet');

    await expect(
      parseWorkbook(
        notAWorkbook,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      ),
    ).rejects.toBeInstanceOf(UnsupportedWorkbookError);
  });

  it('refuses the legacy binary xls by name rather than producing nonsense', async () => {
    const legacy = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]);

    await expect(parseWorkbook(legacy, 'application/vnd.ms-excel')).rejects.toThrow(/xls/);
  });

  it('says which part is missing when a workbook is incomplete', async () => {
    const bytes = await buildZip([{ name: 'xl/workbook.xml', content: '<workbook/>' }]);

    await expect(parseXlsx(bytes)).rejects.toThrow(/גיליון/);
  });
});

describe('parseWorkbook', () => {
  it('trusts the bytes over the declared type', async () => {
    // A CSV saved with a spreadsheet MIME type still reads as CSV.
    const csv = new TextEncoder().encode('category,amount\nfuel,10');

    const rows = await parseWorkbook(csv, 'text/csv');

    expect(rows[1]).toEqual(['fuel', '10']);
  });

  it('refuses a binary file declared as CSV instead of reading it as a sheet', async () => {
    // A picture's header: bytes no text file contains. PostgreSQL stores no
    // NUL in text or jsonb, so letting one through ended in a server error.
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);

    await expect(parseWorkbook(png, 'text/csv')).rejects.toBeInstanceOf(UnsupportedWorkbookError);
  });

  it('refuses a workbook whose cell decodes to a NUL', async () => {
    // Written by hand: the writer escapes "&", and this cell must reach the
    // reader as the character reference itself.
    const bytes = await buildZip([
      {
        name: 'xl/worksheets/sheet1.xml',
        content:
          '<worksheet><sheetData>' +
          '<row r="1"><c r="A1" t="inlineStr"><is><t>category</t></is></c></row>' +
          '<row r="2"><c r="A2" t="inlineStr"><is><t>fuel&#0;</t></is></c></row>' +
          '</sheetData></worksheet>',
      },
    ]);

    await expect(
      parseWorkbook(bytes, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    ).rejects.toBeInstanceOf(UnsupportedWorkbookError);
  });
});

describe('normaliseAmount', () => {
  it('pads to the agora without going through a float', () => {
    expect(normaliseAmount('1234.5')).toBe('1234.50');
    expect(normaliseAmount('7')).toBe('7.00');
  });

  it('strips what a spreadsheet adds and nothing else', () => {
    expect(normaliseAmount('₪1,234.56')).toBe('1234.56');
  });

  it('refuses a negative amount, which the table would reject anyway', () => {
    expect(normaliseAmount('-5.00')).toBeNull();
  });

  it('refuses more precision than money has', () => {
    expect(normaliseAmount('1.234')).toBeNull();
  });

  it('refuses text', () => {
    expect(normaliseAmount('about a hundred')).toBeNull();
  });
});

describe('normaliseDate', () => {
  it('takes an ISO date as written', () => {
    expect(normaliseDate('2026-03-01')).toBe('2026-03-01');
  });

  it('converts the serial an Excel date cell actually contains', () => {
    expect(normaliseDate(String(isoDateToExcelSerial('2026-03-01')))).toBe('2026-03-01');
  });

  it('refuses a date that does not exist', () => {
    expect(normaliseDate('2026-02-30')).toBeNull();
  });

  it('refuses a slash date rather than guessing which half is the month', () => {
    // 03/04/2026 is the third of April to the office and the fourth of March
    // to the file format. Guessing would mis-date an expense invisibly.
    expect(normaliseDate('03/04/2026')).toBeNull();
  });

  it('refuses a number that cannot be a business date', () => {
    expect(normaliseDate('25')).toBeNull();
  });
});

describe('readExpenseSheet', () => {
  const header = ['category', 'date', 'amount', 'description'];

  it('reads a good sheet into rows', () => {
    const result = readExpenseSheet(
      [header, ['fuel', '2026-03-01', '120.50', 'תדלוק']],
      CATEGORIES,
    );

    expect(result.errors).toEqual([]);
    expect(result.rows).toEqual([
      {
        row: 2,
        categoryId: 'cat-fuel',
        categoryName: 'fuel',
        date: '2026-03-01',
        amount: '120.50',
        description: 'תדלוק',
      },
    ]);
  });

  it('accepts Hebrew headers, because that is what the office writes', () => {
    const result = readExpenseSheet(
      [
        ['קטגוריה', 'תאריך', 'סכום'],
        ['שכירות', '2026-03-01', '5000'],
      ],
      CATEGORIES,
    );

    expect(result.errors).toEqual([]);
    expect(result.rows[0]?.categoryId).toBe('cat-rent');
  });

  it('reports a missing required column instead of importing three-quarters of a file', () => {
    const result = readExpenseSheet([['category', 'description']], CATEGORIES);

    expect(result.rows).toEqual([]);
    expect(result.errors.map((error) => error.column).sort()).toEqual(['amount', 'date']);
  });

  it('refuses a category that does not exist rather than creating it', () => {
    // A typo becoming a permanent category would quietly split a year of
    // reporting in two.
    const result = readExpenseSheet([header, ['feul', '2026-03-01', '10']], CATEGORIES);

    expect(result.rows).toEqual([]);
    expect(result.errors[0]).toMatchObject({
      row: 2,
      column: 'category',
      code: 'UNKNOWN_CATEGORY',
    });
  });

  it('reports every bad row, not just the first', () => {
    const result = readExpenseSheet(
      [
        header,
        ['fuel', 'not a date', '10'],
        ['nope', '2026-03-01', '10'],
        ['fuel', '2026-03-01', 'lots'],
      ],
      CATEGORIES,
    );

    // Somebody fixing a spreadsheet needs the whole list.
    expect(result.errors.map((error) => error.row)).toEqual([2, 3, 4]);
    expect(result.rows).toEqual([]);
  });

  it('reports every problem in one row separately', () => {
    const result = readExpenseSheet([header, ['nope', 'never', 'lots']], CATEGORIES);

    expect(result.errors.map((error) => error.column).sort()).toEqual([
      'amount',
      'category',
      'date',
    ]);
  });

  it('skips a blank line without calling it an error', () => {
    const result = readExpenseSheet(
      [header, ['', '', '', ''], ['fuel', '2026-03-01', '10']],
      CATEGORIES,
    );

    expect(result.errors).toEqual([]);
    expect(result.rows).toHaveLength(1);
    // The row number is the one shown in the spreadsheet, so a person can find it.
    expect(result.rows[0]?.row).toBe(3);
  });

  it('reads an empty description as no description', () => {
    const result = readExpenseSheet([header, ['fuel', '2026-03-01', '10', '  ']], CATEGORIES);

    expect(result.rows[0]?.description).toBeNull();
  });

  it('refuses an amount the ledger cannot hold, as the manual entry does', () => {
    // numeric(12, 2): ten digits before the point, the same ceiling as moneySchema.
    const result = readExpenseSheet(
      [header, ['fuel', '2026-03-01', '9999999999.99'], ['fuel', '2026-03-01', '10000000000']],
      CATEGORIES,
    );

    expect(result.rows.map((row) => row.amount)).toEqual(['9999999999.99']);
    expect(result.errors).toEqual([
      expect.objectContaining({ row: 3, column: 'amount', code: 'INVALID_AMOUNT' }),
    ]);
  });

  it('refuses a description longer than the manual entry takes', () => {
    const result = readExpenseSheet(
      [
        header,
        ['fuel', '2026-03-01', '10', 'x'.repeat(1000)],
        ['fuel', '2026-03-01', '10', 'x'.repeat(1001)],
      ],
      CATEGORIES,
    );

    expect(result.rows.map((row) => row.row)).toEqual([2]);
    expect(result.errors).toEqual([
      expect.objectContaining({ row: 3, column: 'description', code: 'TOO_LONG' }),
    ]);
  });

  it('calls an empty file empty', () => {
    expect(readExpenseSheet([], CATEGORIES).errors[0]?.code).toBe('EMPTY_FILE');
  });
});
