import { parseCsv } from './csv.ts';
import { parseXlsx } from './xlsx.ts';

export * from './csv.ts';
export * from './expense-rows.ts';
export * from './xlsx.ts';
export * from './zip.ts';

/**
 * Reading a workbook, whatever the office happened to save it as.
 *
 * The `.xls` of Excel 2003 is deliberately not supported. It is a compound
 * binary document with an entirely different structure, the bucket's MIME
 * allow-list lets one through, and reading it would need a library that does
 * not exist here — so it is refused by name. A file that cannot be read says
 * so, rather than being parsed into something that looks like data.
 */
export class UnsupportedWorkbookError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsupportedWorkbookError';
  }
}

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const LEGACY_XLS_MIME = 'application/vnd.ms-excel';

/** A ZIP, and therefore an .xlsx, begins with `PK`. */
function looksLikeZip(bytes: Uint8Array): boolean {
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

/**
 * Rows of raw cell text.
 *
 * The declared MIME type is a hint, not the decision: the office renames files
 * and browsers guess types, so the bytes are what settle it. A `.csv` saved
 * with an `.xlsx` name still reads as CSV.
 */
export async function parseWorkbook(
  bytes: Uint8Array,
  declaredMimeType: string,
): Promise<string[][]> {
  if (looksLikeZip(bytes)) {
    const sheet = await parseXlsx(bytes);
    return refuseNul(sheet.rows, 'בקובץ יש תו שאינו טקסט (NUL). יש לשמור אותו מחדש ב-Excel.');
  }

  if (declaredMimeType === XLSX_MIME) {
    throw new UnsupportedWorkbookError('הקובץ אינו קובץ Excel תקין.');
  }

  if (declaredMimeType === LEGACY_XLS_MIME) {
    throw new UnsupportedWorkbookError(
      'פורמט xls הישן אינו נתמך. יש לשמור את הקובץ כ-xlsx או כ-CSV.',
    );
  }

  /*
   * A text file has no NUL byte; a picture, a PDF or a UTF-16 export almost
   * always has one (release gates, item 22). Without this a binary file
   * renamed .csv was "read" as a sheet with the wrong columns, and a NUL that
   * reached an error message or a row failed in PostgreSQL — which stores no
   * NUL in text or jsonb — as a server error instead of a file error.
   */
  if (bytes.includes(0)) {
    throw new UnsupportedWorkbookError(
      'הקובץ אינו קובץ CSV תקין. יש לשמור אותו כ-CSV בקידוד UTF-8 או כ-xlsx.',
    );
  }

  return parseCsv(new TextDecoder('utf-8').decode(bytes));
}

/** The same refusal for a workbook whose cells decode to a NUL (`&#0;`). */
function refuseNul(rows: string[][], message: string): string[][] {
  if (rows.some((row) => row.some((cell) => cell.includes('\u0000')))) {
    throw new UnsupportedWorkbookError(message);
  }
  return rows;
}
