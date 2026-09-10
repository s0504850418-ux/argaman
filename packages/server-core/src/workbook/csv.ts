/**
 * CSV, per RFC 4180.
 *
 * Written out rather than split on commas, because the two things a hand-rolled
 * split gets wrong are exactly the two things an expense sheet contains: a
 * description with a comma in it, and a quoted field with a line break. Both
 * would silently shift every later column, and a shifted column in an import
 * of money is a wrong number nobody can see.
 */

/** Strips the byte-order mark Excel writes at the head of a CSV it exports. */
function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function parseCsv(input: string): string[][] {
  const text = stripBom(input);
  const rows: string[][] = [];

  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let sawAnything = false;

  const endField = (): void => {
    row.push(field);
    field = '';
  };

  const endRow = (): void => {
    endField();
    rows.push(row);
    row = [];
  };

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    sawAnything = true;

    if (inQuotes) {
      if (char !== '"') {
        field += char;
        continue;
      }
      // A doubled quote inside a quoted field is one literal quote.
      if (text[index + 1] === '"') {
        field += '"';
        index += 1;
        continue;
      }
      inQuotes = false;
      continue;
    }

    if (char === '"') {
      inQuotes = true;
      continue;
    }
    if (char === ',') {
      endField();
      continue;
    }
    if (char === '\r') {
      // CRLF and a lone CR both end the row; the LF is consumed with it.
      if (text[index + 1] === '\n') index += 1;
      endRow();
      continue;
    }
    if (char === '\n') {
      endRow();
      continue;
    }
    field += char;
  }

  // A file that does not end with a newline still has a last row; one that
  // ends with a newline does not have an extra empty one.
  if (field !== '' || row.length > 0) endRow();
  else if (!sawAnything) return [];

  // Trailing blank lines are noise, not rows.
  while (rows.length > 0) {
    const last = rows[rows.length - 1]!;
    if (last.length === 1 && last[0]!.trim() === '') rows.pop();
    else break;
  }

  return rows;
}
