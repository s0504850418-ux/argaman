import { LEAD_ACTIVITY_TYPES, LEAD_SOURCES, LEAD_STAGES } from '@argaman/shared-types';
import type { LeadActivityType, LeadSource, LeadStage } from '@argaman/shared-types';
import {
  LEAD_ACTIVITY_IMPORT_COLUMNS,
  LEAD_ACTIVITY_IMPORT_REQUIRED_COLUMNS,
  LEAD_IMPORT_COLUMNS,
  LEAD_IMPORT_REQUIRED_COLUMNS,
} from '@argaman/shared-validation';

/**
 * Reading the two CSV files of the temporary-CRM import, cell by cell.
 *
 * Pure: a parsed sheet in, typed rows and row-level errors out, nothing
 * consulted. The rule that shapes every check here is the contract's first:
 * **nothing is coerced.** A source that is not one of the six, a timestamp
 * that is not ISO 8601 with an offset, a lost lead with no reason — each is an
 * error naming the row and the column, never a guess. Somebody fixing the
 * export needs the whole list, so every row is read even after the first
 * failure.
 *
 * Row numbers are 1-based and include the header, so they match what a
 * spreadsheet shows.
 */

export interface ImportRowError {
  /** 1-based, header included. Row 1 is the header itself. */
  row: number;
  column: string;
  code: string;
  message: string;
}

export interface LeadImportRow {
  row: number;
  externalId: string;
  businessName: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  serviceArea: string | null;
  source: LeadSource;
  stage: LeadStage;
  /** Lower-cased. Mapped to an employee later; never guessed here. */
  ownerEmail: string | null;
  notes: string | null;
  /** ISO instants, normalised to UTC. */
  nextFollowUpAt: string | null;
  lostReason: string | null;
  wonAt: string | null;
  lostAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface ActivityImportRow {
  row: number;
  externalId: string;
  leadExternalId: string;
  activityType: LeadActivityType;
  body: string | null;
  occurredAt: string;
  actorEmail: string | null;
}

export interface ReadResult<T> {
  rows: T[];
  errors: ImportRowError[];
}

/**
 * ISO 8601 with a time and an explicit offset or `Z`.
 *
 * A bare date, or a date-time with no offset, is refused: the export does not
 * say which day a bare `2026-03-01` means east of Greenwich, and a wall-clock
 * time with no zone is a guess about where the exporting machine stood.
 */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/** The instant as UTC ISO, or null when the text is not one. */
export function normaliseTimestamp(value: string): string | null {
  if (!TIMESTAMP.test(value)) return null;
  const millis = Date.parse(value);
  return Number.isNaN(millis) ? null : new Date(millis).toISOString();
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Trimmed and lower-cased: the form e-mail addresses are compared in. */
export function normaliseEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** Activity types an export may carry. The system writes the other two itself. */
export const IMPORTABLE_ACTIVITY_TYPES: readonly LeadActivityType[] = LEAD_ACTIVITY_TYPES.filter(
  (type) => type !== 'created' && type !== 'converted',
);

const MAX_EXTERNAL_ID = 100;

interface Header {
  index: Map<string, number>;
  errors: ImportRowError[];
}

function readHeader(
  sheet: readonly (readonly string[])[],
  known: readonly string[],
  required: readonly string[],
): Header {
  const errors: ImportRowError[] = [];
  const index = new Map<string, number>();
  const cells = sheet[0] ?? [];

  cells.forEach((cell, position) => {
    const name = cell.trim().toLowerCase();
    if (name === '') {
      errors.push({
        row: 1,
        column: `#${String(position + 1)}`,
        code: 'EMPTY_COLUMN_NAME',
        message: 'עמודה ללא כותרת.',
      });
      return;
    }
    if (!known.includes(name)) {
      errors.push({
        row: 1,
        column: name,
        code: 'UNKNOWN_COLUMN',
        message: 'עמודה שאינה חלק מהחוזה. הסירו אותה מהייצוא או תקנו את שמה.',
      });
      return;
    }
    if (index.has(name)) {
      errors.push({ row: 1, column: name, code: 'DUPLICATE_COLUMN', message: 'עמודה כפולה.' });
      return;
    }
    index.set(name, position);
  });

  for (const name of required) {
    if (!index.has(name)) {
      errors.push({ row: 1, column: name, code: 'MISSING_COLUMN', message: 'עמודת חובה חסרה.' });
    }
  }

  return { index, errors };
}

/** A cell by column name: trimmed, and null when empty or absent. */
function cellReader(index: Map<string, number>, cells: readonly string[]) {
  return (column: string): string | null => {
    const position = index.get(column);
    if (position === undefined) return null;
    const value = (cells[position] ?? '').trim();
    return value === '' ? null : value;
  };
}

function isBlankRow(cells: readonly string[]): boolean {
  return cells.every((cell) => cell.trim() === '');
}

interface RowChecker {
  errors: ImportRowError[];
  fail: (column: string, code: string, message: string) => void;
  text: (column: string, max: number) => string | null;
  requiredText: (column: string, max: number, label: string) => string | null;
  timestamp: (column: string) => string | null;
}

function checker(row: number, cell: (column: string) => string | null): RowChecker {
  const errors: ImportRowError[] = [];
  const fail = (column: string, code: string, message: string): void => {
    errors.push({ row, column, code, message });
  };
  const text = (column: string, max: number): string | null => {
    const value = cell(column);
    if (value !== null && value.length > max) {
      fail(column, 'TOO_LONG', `ארוך מדי (עד ${String(max)} תווים).`);
      return null;
    }
    return value;
  };
  const requiredText = (column: string, max: number, label: string): string | null => {
    const value = text(column, max);
    if (value === null && !errors.some((error) => error.column === column)) {
      fail(column, 'REQUIRED', `${label} הוא שדה חובה.`);
    }
    return value;
  };
  const timestamp = (column: string): string | null => {
    const value = cell(column);
    if (value === null) return null;
    const normalised = normaliseTimestamp(value);
    if (normalised === null) {
      fail(column, 'INVALID_TIMESTAMP', 'תאריך ושעה חייבים להיות בפורמט ISO 8601 עם אזור זמן.');
    }
    return normalised;
  };
  return { errors, fail, text, requiredText, timestamp };
}

export function readLeadRows(sheet: readonly (readonly string[])[]): ReadResult<LeadImportRow> {
  const header = readHeader(sheet, LEAD_IMPORT_COLUMNS, LEAD_IMPORT_REQUIRED_COLUMNS);
  const errors = [...header.errors];
  const rows: LeadImportRow[] = [];
  if (header.errors.length > 0) return { rows, errors };

  const seen = new Map<string, number>();

  sheet.slice(1).forEach((cells, offset) => {
    if (isBlankRow(cells)) return;
    const row = offset + 2;
    const cell = cellReader(header.index, cells);
    const check = checker(row, cell);

    const externalId = check.requiredText('external_id', MAX_EXTERNAL_ID, 'מזהה חיצוני');
    const businessName = check.requiredText('business_name', 200, 'שם העסק');
    const contactName = check.text('contact_name', 200);
    const phone = check.text('phone', 40);
    const email = check.text('email', 320);
    const address = check.text('address', 500);
    const serviceArea = check.text('service_area', 200);
    const notes = check.text('notes', 4000);
    const lostReason = check.text('lost_reason', 1000);
    const ownerRaw = check.text('owner_email', 320);

    if (email !== null && !EMAIL.test(email)) {
      check.fail('email', 'INVALID_EMAIL', 'כתובת דוא״ל אינה תקינה.');
    }
    if (ownerRaw !== null && !EMAIL.test(ownerRaw)) {
      check.fail('owner_email', 'INVALID_EMAIL', 'כתובת דוא״ל של האחראי אינה תקינה.');
    }

    const sourceRaw = cell('source');
    const source = (LEAD_SOURCES as readonly string[]).includes(sourceRaw ?? '')
      ? (sourceRaw as LeadSource)
      : null;
    if (source === null) {
      check.fail(
        'source',
        sourceRaw === null ? 'REQUIRED' : 'INVALID_SOURCE',
        `מקור הליד חייב להיות אחד מ: ${LEAD_SOURCES.join(', ')}.`,
      );
    }

    const stageRaw = cell('stage');
    const stage = (LEAD_STAGES as readonly string[]).includes(stageRaw ?? '')
      ? (stageRaw as LeadStage)
      : null;
    if (stage === null) {
      check.fail(
        'stage',
        stageRaw === null ? 'REQUIRED' : 'INVALID_STAGE',
        `שלב הליד חייב להיות אחד מ: ${LEAD_STAGES.join(', ')}.`,
      );
    }

    const nextFollowUpAt = check.timestamp('next_follow_up_at');
    const wonAt = check.timestamp('won_at');
    const lostAt = check.timestamp('lost_at');
    const createdAt = check.timestamp('created_at');
    const updatedAt = check.timestamp('updated_at');

    // The outcome and its evidence travel together, or the row is wrong.
    if (stage === 'lost') {
      if (lostReason === null) {
        check.fail('lost_reason', 'REQUIRED', 'ליד שנסגר ללא עסקה חייב סיבה.');
      }
      if (lostAt === null && cell('lost_at') === null) {
        check.fail('lost_at', 'REQUIRED', 'ליד שנסגר ללא עסקה חייב מועד סגירה.');
      }
    } else if (cell('lost_at') !== null || lostReason !== null) {
      check.fail(
        'stage',
        'INCONSISTENT_OUTCOME',
        'סיבת סגירה או מועד סגירה ללא עסקה בליד שאינו lost.',
      );
    }
    if (stage === 'won') {
      if (wonAt === null && cell('won_at') === null) {
        check.fail('won_at', 'REQUIRED', 'ליד שנסגר בהצלחה חייב מועד סגירה.');
      }
    } else if (cell('won_at') !== null) {
      check.fail('stage', 'INCONSISTENT_OUTCOME', 'מועד סגירה בהצלחה בליד שאינו won.');
    }

    if (createdAt !== null) {
      for (const [column, value] of [
        ['updated_at', updatedAt],
        ['won_at', wonAt],
        ['lost_at', lostAt],
      ] as const) {
        if (value !== null && value < createdAt) {
          check.fail(column, 'BEFORE_CREATED', 'מוקדם ממועד יצירת הליד.');
        }
      }
    }

    if (externalId !== null) {
      const first = seen.get(externalId);
      if (first !== undefined) {
        check.fail(
          'external_id',
          'DUPLICATE_IN_FILE',
          `מזהה חיצוני מופיע כבר בשורה ${String(first)}.`,
        );
      } else {
        seen.set(externalId, row);
      }
    }

    if (check.errors.length > 0 || externalId === null || businessName === null) {
      errors.push(...check.errors);
      return;
    }

    rows.push({
      row,
      externalId,
      businessName,
      contactName,
      phone,
      email,
      address,
      serviceArea,
      source: source!,
      stage: stage!,
      ownerEmail: ownerRaw === null ? null : normaliseEmail(ownerRaw),
      notes,
      nextFollowUpAt,
      lostReason,
      wonAt,
      lostAt,
      createdAt,
      updatedAt,
    });
  });

  return { rows, errors };
}

export function readActivityRows(
  sheet: readonly (readonly string[])[],
): ReadResult<ActivityImportRow> {
  const header = readHeader(
    sheet,
    LEAD_ACTIVITY_IMPORT_COLUMNS,
    LEAD_ACTIVITY_IMPORT_REQUIRED_COLUMNS,
  );
  const errors = [...header.errors];
  const rows: ActivityImportRow[] = [];
  if (header.errors.length > 0) return { rows, errors };

  const seen = new Map<string, number>();

  sheet.slice(1).forEach((cells, offset) => {
    if (isBlankRow(cells)) return;
    const row = offset + 2;
    const cell = cellReader(header.index, cells);
    const check = checker(row, cell);

    const externalId = check.requiredText('external_id', MAX_EXTERNAL_ID, 'מזהה חיצוני');
    const leadExternalId = check.requiredText(
      'lead_external_id',
      MAX_EXTERNAL_ID,
      'מזהה הליד החיצוני',
    );
    const body = check.text('body', 4000);
    const actorRaw = check.text('actor_email', 320);

    if (actorRaw !== null && !EMAIL.test(actorRaw)) {
      check.fail('actor_email', 'INVALID_EMAIL', 'כתובת דוא״ל של המבצע אינה תקינה.');
    }

    const typeRaw = cell('activity_type');
    const activityType = (IMPORTABLE_ACTIVITY_TYPES as readonly string[]).includes(typeRaw ?? '')
      ? (typeRaw as LeadActivityType)
      : null;
    if (activityType === null) {
      check.fail(
        'activity_type',
        typeRaw === null ? 'REQUIRED' : 'INVALID_ACTIVITY_TYPE',
        `סוג הפעילות חייב להיות אחד מ: ${IMPORTABLE_ACTIVITY_TYPES.join(', ')}.`,
      );
    }
    if (activityType === 'note_added' && body === null) {
      check.fail('body', 'REQUIRED', 'הערה חייבת תוכן.');
    }

    const occurredRaw = cell('occurred_at');
    const occurredAt = check.timestamp('occurred_at');
    if (occurredRaw === null) {
      check.fail('occurred_at', 'REQUIRED', 'מועד הפעילות הוא שדה חובה.');
    }

    if (externalId !== null) {
      const first = seen.get(externalId);
      if (first !== undefined) {
        check.fail(
          'external_id',
          'DUPLICATE_IN_FILE',
          `מזהה חיצוני מופיע כבר בשורה ${String(first)}.`,
        );
      } else {
        seen.set(externalId, row);
      }
    }

    if (
      check.errors.length > 0 ||
      externalId === null ||
      leadExternalId === null ||
      activityType === null ||
      occurredAt === null
    ) {
      errors.push(...check.errors);
      return;
    }

    rows.push({
      row,
      externalId,
      leadExternalId,
      activityType,
      body,
      occurredAt,
      actorEmail: actorRaw === null ? null : normaliseEmail(actorRaw),
    });
  });

  return { rows, errors };
}
