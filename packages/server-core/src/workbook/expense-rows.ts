import { EXPENSE_DESCRIPTION_MAX_CHARS, moneySchema } from '@argaman/shared-validation';

import { excelSerialToIsoDate } from './xlsx.ts';

/**
 * Turning a spreadsheet into expenses, or into errors.
 *
 * Doc 2 section 12 names Validate and Errors as their own stages of the
 * mandatory flow but says nothing about what is validated — so the rules here
 * are exactly the `expenses` columns in ERD.md section 8, the constraints the
 * table already carries, and the limits the manual entry already applies to
 * the same columns (the amount's ceiling, the description's length), and
 * nothing more. No rule is invented about what an expense may be; only about
 * whether a cell can be read as one.
 *
 * Everything is refused rather than guessed. A date this cannot read with
 * certainty becomes an error a person fixes in the file, because an import of
 * money that quietly reinterprets an ambiguous cell is worse than one that
 * stops.
 */

export interface RowError {
  /** 1-based, counting the header — the number shown in the spreadsheet. */
  row: number;
  column: string;
  code: string;
  message: string;
}

export interface ParsedExpenseRow {
  row: number;
  categoryId: string;
  categoryName: string;
  date: string;
  /** A decimal string. Never a number: money does not pass through a float. */
  amount: string;
  description: string | null;
}

export interface ExpenseSheetResult {
  rows: ParsedExpenseRow[];
  errors: RowError[];
}

/**
 * Header aliases.
 *
 * The office writes its spreadsheets in Hebrew. Accepting both spellings is
 * tolerance about input, not a business rule — the columns themselves are
 * exactly the ones the ERD defines.
 */
const HEADER_COLUMNS = ['category', 'date', 'amount', 'description'] as const;
export type HeaderColumn = (typeof HEADER_COLUMNS)[number];

const HEADER_ALIASES: Readonly<Record<HeaderColumn, readonly string[]>> = {
  category: ['category', 'קטגוריה'],
  date: ['date', 'תאריך'],
  amount: ['amount', 'סכום'],
  description: ['description', 'תיאור', 'פירוט'],
};

const REQUIRED_COLUMNS = ['category', 'date', 'amount'] as const;

const MISSING_COLUMN_LABEL: Readonly<Record<(typeof REQUIRED_COLUMNS)[number], string>> = {
  category: 'קטגוריה',
  date: 'תאריך',
  amount: 'סכום',
};

/** Dates outside this window are a misread number, not a business expense. */
const EARLIEST_YEAR = 2000;
const LATEST_YEAR = 2100;

function normalise(value: string): string {
  return value.trim().toLowerCase();
}

export interface HeaderMap {
  indexes: Partial<Record<HeaderColumn, number>>;
  errors: RowError[];
}

export function mapHeaders(header: readonly string[]): HeaderMap {
  const indexes: HeaderMap['indexes'] = {};

  for (const column of HEADER_COLUMNS) {
    const index = header.findIndex((cell) => HEADER_ALIASES[column].includes(normalise(cell)));
    if (index >= 0) indexes[column] = index;
  }

  const errors: RowError[] = REQUIRED_COLUMNS.filter((column) => indexes[column] === undefined).map(
    (column) => ({
      row: 1,
      column,
      code: 'MISSING_COLUMN',
      message: `חסרה עמודת ${MISSING_COLUMN_LABEL[column]}.`,
    }),
  );

  return { indexes, errors };
}

/**
 * A money cell as a decimal string.
 *
 * Thousands separators and a shekel sign are stripped because a spreadsheet
 * puts them there; nothing else is accepted, and the value never becomes a
 * number on the way. `1234.5` is padded to `1234.50` by string surgery rather
 * than by `toFixed`, which would round through a float.
 */
export function normaliseAmount(raw: string): string | null {
  const cleaned = raw.trim().replace(/[₪\s]/g, '').replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;

  const [whole, fraction = ''] = cleaned.split('.');
  return `${whole!}.${fraction.padEnd(2, '0')}`;
}

/**
 * A date cell as an ISO date.
 *
 * Two forms only: an ISO date, or the serial number an Excel date cell
 * actually contains. `03/04/2026` is refused on purpose — it is the third of
 * April to the office and the fourth of March to the file format, and there is
 * no way to tell which was meant. Guessing would mis-date an expense with no
 * visible symptom.
 */
export function normaliseDate(raw: string): string | null {
  const value = raw.trim();

  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const parsed = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime())) return null;
    // Rejects 2026-02-30, which parses but is not the date it claims.
    return parsed.toISOString().slice(0, 10) === value ? value : null;
  }

  if (/^\d+(\.\d+)?$/.test(value)) {
    const iso = excelSerialToIsoDate(Number(value));
    if (iso === null) return null;
    const year = Number(iso.slice(0, 4));
    return year >= EARLIEST_YEAR && year <= LATEST_YEAR ? iso : null;
  }

  return null;
}

export interface ExpenseCategoryLookup {
  /** Category id by normalised name. */
  byName: ReadonlyMap<string, string>;
}

/**
 * Reads the sheet.
 *
 * Every row is examined even after the first failure: a person fixing a file
 * needs the whole list, not the first line that stopped it.
 */
export function readExpenseSheet(
  sheet: readonly (readonly string[])[],
  categories: ExpenseCategoryLookup,
): ExpenseSheetResult {
  const errors: RowError[] = [];
  const rows: ParsedExpenseRow[] = [];

  const header = sheet[0];
  if (header === undefined) {
    return {
      rows: [],
      errors: [{ row: 1, column: 'file', code: 'EMPTY_FILE', message: 'הקובץ ריק.' }],
    };
  }

  const { indexes, errors: headerErrors } = mapHeaders(header);
  if (headerErrors.length > 0) return { rows: [], errors: headerErrors };

  const cellAt = (row: readonly string[], index: number | undefined): string =>
    index === undefined ? '' : (row[index] ?? '');

  for (let index = 1; index < sheet.length; index += 1) {
    const raw = sheet[index]!;
    const rowNumber = index + 1;

    // A blank line in the middle of a sheet is formatting, not an expense.
    if (raw.every((cell) => cell.trim() === '')) continue;

    const categoryName = cellAt(raw, indexes.category).trim();
    const dateText = cellAt(raw, indexes.date);
    const amountText = cellAt(raw, indexes.amount);
    const description = cellAt(raw, indexes.description).trim();

    let failed = false;

    const categoryId = categories.byName.get(normalise(categoryName));
    if (categoryName === '') {
      errors.push({
        row: rowNumber,
        column: 'category',
        code: 'REQUIRED',
        message: 'חסרה קטגוריה.',
      });
      failed = true;
    } else if (categoryId === undefined) {
      // Never created on the fly: a typo would become a permanent category and
      // quietly split a year of reporting in two.
      errors.push({
        row: rowNumber,
        column: 'category',
        code: 'UNKNOWN_CATEGORY',
        message: `הקטגוריה "${categoryName}" אינה קיימת במערכת.`,
      });
      failed = true;
    }

    const date = normaliseDate(dateText);
    if (date === null) {
      errors.push({
        row: rowNumber,
        column: 'date',
        code: 'INVALID_DATE',
        message: 'תאריך אינו תקין. יש להשתמש בתא תאריך או בפורמט YYYY-MM-DD.',
      });
      failed = true;
    }

    const amount = normaliseAmount(amountText);
    if (amount === null) {
      errors.push({
        row: rowNumber,
        column: 'amount',
        code: 'INVALID_AMOUNT',
        message: 'סכום אינו תקין. יש להזין מספר חיובי עם עד שתי ספרות אחרי הנקודה.',
      });
      failed = true;
    } else if (!moneySchema.safeParse(amount).success) {
      /*
       * A sum the ledger cannot hold (release gates, item 22). `expenses.amount`
       * is numeric(12, 2), and the manual entry refuses the same sum through
       * this same schema ("הסכום גדול מדי"). Without this the row passed the
       * preview and the confirmation failed on the insert with a server error.
       */
      errors.push({
        row: rowNumber,
        column: 'amount',
        code: 'INVALID_AMOUNT',
        message: 'הסכום גדול מדי.',
      });
      failed = true;
    }

    // The same ceiling the manual entry keeps (createExpenseSchema): a row the
    // import lets in must be one the correction form can take back out.
    if (description.length > EXPENSE_DESCRIPTION_MAX_CHARS) {
      errors.push({
        row: rowNumber,
        column: 'description',
        code: 'TOO_LONG',
        message: `התיאור ארוך מדי (עד ${String(EXPENSE_DESCRIPTION_MAX_CHARS)} תווים).`,
      });
      failed = true;
    }

    if (failed || categoryId === undefined || date === null || amount === null) continue;

    rows.push({
      row: rowNumber,
      categoryId,
      categoryName,
      date,
      amount,
      description: description === '' ? null : description,
    });
  }

  return { rows, errors };
}
