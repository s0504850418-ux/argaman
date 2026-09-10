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
    return sheet.rows;
  }

  if (declaredMimeType === XLSX_MIME) {
    throw new UnsupportedWorkbookError('הקובץ אינו קובץ Excel תקין.');
  }

  if (declaredMimeType === LEGACY_XLS_MIME) {
    throw new UnsupportedWorkbookError(
      'פורמט xls הישן אינו נתמך. יש לשמור את הקובץ כ-xlsx או כ-CSV.',
    );
  }

  return parseCsv(new TextDecoder('utf-8').decode(bytes));
}
