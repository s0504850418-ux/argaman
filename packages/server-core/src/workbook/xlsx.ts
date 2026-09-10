import { openZip } from './zip.ts';

/**
 * Just enough Office Open XML to read a sheet of expenses.
 *
 * A workbook is a ZIP of XML parts. The parts this reads are machine-written
 * and narrow in shape, so they are scanned rather than fed to a full XML
 * parser — there is no parser in either runtime and no dependency available
 * offline.
 *
 * Two details matter more than the rest, because getting either wrong shifts a
 * column and a shifted column in an import of money is a wrong number nobody
 * can see:
 *
 *   * **Cells are placed by their reference, not by their order.** Excel omits
 *     empty cells entirely, so a row reading `A1, C1` has nothing in B. Reading
 *     positionally would slide C's value into B.
 *   * **Shared strings are indirect.** Most text in a workbook lives once in
 *     `sharedStrings.xml` and the cell holds an index into it.
 */

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function decodeXmlText(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      return String.fromCodePoint(Number.parseInt(entity.slice(2), 16));
    }
    if (entity.startsWith('#')) {
      return String.fromCodePoint(Number.parseInt(entity.slice(1), 10));
    }
    return ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

function attribute(tag: string, name: string): string | null {
  const match = new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`).exec(tag);
  return match === null ? null : decodeXmlText(match[1]!);
}

/** `A` is 0, `Z` is 25, `AA` is 26. */
export function columnIndexFromReference(reference: string): number {
  const letters = /^([A-Z]+)/.exec(reference.toUpperCase());
  if (letters === null) return -1;

  let index = 0;
  for (const letter of letters[1]!) {
    index = index * 26 + (letter.charCodeAt(0) - 64);
  }
  return index - 1;
}

/** Every `<t>` inside one `<si>`, joined — a string split into runs is still one string. */
function readSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  const items = xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g);

  for (const item of items) {
    const inner = item[1] ?? '';
    let text = '';
    for (const part of inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
      text += decodeXmlText(part[1]!);
    }
    strings.push(text);
  }

  return strings;
}

/**
 * The first sheet, resolved through the workbook rather than guessed from the
 * ZIP entry names — entry order is not sheet order, and a workbook whose first
 * sheet is `sheet3.xml` is perfectly legal.
 */
async function firstSheetPath(archive: ReturnType<typeof openZip>): Promise<string> {
  if (archive.has('xl/workbook.xml') && archive.has('xl/_rels/workbook.xml.rels')) {
    const workbook = await archive.readText('xl/workbook.xml');
    const sheet = /<sheet\b[^>]*\/?>/.exec(workbook);
    const relationshipId = sheet === null ? null : attribute(sheet[0], 'r:id');

    if (relationshipId !== null) {
      const rels = await archive.readText('xl/_rels/workbook.xml.rels');
      for (const relationship of rels.matchAll(/<Relationship\b[^>]*\/?>/g)) {
        if (attribute(relationship[0], 'Id') !== relationshipId) continue;
        const target = attribute(relationship[0], 'Target');
        if (target === null) break;
        const path = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
        if (archive.has(path)) return path;
      }
    }
  }

  const fallback = archive.names().find((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name));
  if (fallback === undefined) {
    throw new Error('לא נמצא גיליון בקובץ.');
  }
  return fallback;
}

/**
 * Excel's day zero.
 *
 * Serial 1 is 1900-01-01, and the format also believes 1900 was a leap year —
 * a bug preserved from Lotus 1-2-3 and now part of the file format. Offsetting
 * by 25569 days to the Unix epoch accounts for it, which is why the arithmetic
 * looks off by one from what the calendar would suggest.
 */
const EXCEL_EPOCH_OFFSET_DAYS = 25569;
const MILLISECONDS_PER_DAY = 86_400_000;

/** A serial number as the date Excel means by it, in ISO form. */
export function excelSerialToIsoDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial <= 0) return null;
  const milliseconds = Math.round((serial - EXCEL_EPOCH_OFFSET_DAYS) * MILLISECONDS_PER_DAY);
  const date = new Date(milliseconds);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

export interface WorkbookSheet {
  /** Rows of raw cell text, cells placed at their true column index. */
  rows: string[][];
}

export async function parseXlsx(bytes: Uint8Array): Promise<WorkbookSheet> {
  const archive = openZip(bytes);

  const shared = archive.has('xl/sharedStrings.xml')
    ? readSharedStrings(await archive.readText('xl/sharedStrings.xml'))
    : [];

  const sheetXml = await archive.readText(await firstSheetPath(archive));
  const rows: string[][] = [];

  for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g)) {
    const inner = rowMatch[1] ?? '';
    const cells: string[] = [];

    for (const cellMatch of inner.matchAll(/<c\b[^>]*\/>|<c\b[^>]*>[\s\S]*?<\/c>/g)) {
      const cell = cellMatch[0];
      const openTag = /<c\b[^>]*?\/?>/.exec(cell)?.[0] ?? '';
      const reference = attribute(openTag, 'r');
      const type = attribute(openTag, 't');

      let value = '';
      if (type === 'inlineStr') {
        for (const part of cell.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)) {
          value += decodeXmlText(part[1]!);
        }
      } else {
        const raw = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(cell);
        const text = raw === null ? '' : decodeXmlText(raw[1]!);
        if (type === 's') {
          const index = Number.parseInt(text, 10);
          value = Number.isInteger(index) ? (shared[index] ?? '') : '';
        } else {
          value = text;
        }
      }

      // Placed by reference: an omitted empty cell must leave a hole, not
      // shift everything after it one column left.
      const columnIndex = reference === null ? cells.length : columnIndexFromReference(reference);
      const target = columnIndex >= 0 ? columnIndex : cells.length;
      while (cells.length < target) cells.push('');
      cells[target] = value;
    }

    rows.push(cells);
  }

  return { rows };
}
