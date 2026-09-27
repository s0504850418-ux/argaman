/**
 * Builds a real `.xlsx` in memory, so the parser is tested against a workbook
 * rather than against a fixture that flatters it.
 *
 * Deliberately not the inverse of the reader. The reader finds entries through
 * the central directory and inflates them; this writer lays out the archive by
 * hand and deflates with `CompressionStream`, so a bug in one is very unlikely
 * to be cancelled out by the same bug in the other.
 *
 * Entries are deflated rather than stored, because deflate is what Excel
 * actually emits and the stored path would leave the reader's inflate branch
 * unexercised.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff]!;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
  const compressed = await new Response(
    source.pipeThrough(new CompressionStream('deflate-raw')),
  ).arrayBuffer();
  return new Uint8Array(compressed);
}

class ByteWriter {
  private readonly chunks: Uint8Array[] = [];
  private size = 0;

  get length(): number {
    return this.size;
  }

  push(bytes: Uint8Array): void {
    this.chunks.push(bytes);
    this.size += bytes.length;
  }

  uint16(value: number): void {
    this.push(new Uint8Array([value & 0xff, (value >>> 8) & 0xff]));
  }

  uint32(value: number): void {
    this.push(
      new Uint8Array([
        value & 0xff,
        (value >>> 8) & 0xff,
        (value >>> 16) & 0xff,
        (value >>> 24) & 0xff,
      ]),
    );
  }

  toBytes(): Uint8Array {
    const out = new Uint8Array(this.size);
    let offset = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }
}

export interface ZipEntry {
  name: string;
  content: string;
}

export async function buildZip(entries: readonly ZipEntry[]): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const writer = new ByteWriter();

  const central: {
    name: Uint8Array;
    crc: number;
    compressed: number;
    uncompressed: number;
    offset: number;
  }[] = [];

  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const raw = encoder.encode(entry.content);
    const deflated = await deflateRaw(raw);
    const crc = crc32(raw);
    const offset = writer.length;

    writer.uint32(0x04034b50);
    writer.uint16(20); // version needed
    writer.uint16(0); // flags
    writer.uint16(8); // deflate
    writer.uint16(0); // time
    writer.uint16(0); // date
    writer.uint32(crc);
    writer.uint32(deflated.length);
    writer.uint32(raw.length);
    writer.uint16(name.length);
    writer.uint16(0); // extra
    writer.push(name);
    writer.push(deflated);

    central.push({ name, crc, compressed: deflated.length, uncompressed: raw.length, offset });
  }

  const directoryOffset = writer.length;

  for (const entry of central) {
    writer.uint32(0x02014b50);
    writer.uint16(20); // version made by
    writer.uint16(20); // version needed
    writer.uint16(0); // flags
    writer.uint16(8); // deflate
    writer.uint16(0); // time
    writer.uint16(0); // date
    writer.uint32(entry.crc);
    writer.uint32(entry.compressed);
    writer.uint32(entry.uncompressed);
    writer.uint16(entry.name.length);
    writer.uint16(0); // extra
    writer.uint16(0); // comment
    writer.uint16(0); // disk
    writer.uint16(0); // internal attrs
    writer.uint32(0); // external attrs
    writer.uint32(entry.offset);
    writer.push(entry.name);
  }

  const directorySize = writer.length - directoryOffset;

  writer.uint32(0x06054b50);
  writer.uint16(0); // this disk
  writer.uint16(0); // disk with directory
  writer.uint16(central.length);
  writer.uint16(central.length);
  writer.uint32(directorySize);
  writer.uint32(directoryOffset);
  writer.uint16(0); // comment length

  return writer.toBytes();
}

const escapeXml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const columnLetter = (index: number): string => {
  let letters = '';
  let remaining = index;
  while (remaining >= 0) {
    letters = String.fromCharCode(65 + (remaining % 26)) + letters;
    remaining = Math.floor(remaining / 26) - 1;
  }
  return letters;
};

/**
 * A cell. A string goes through the shared-string table the way Excel writes
 * one; a number is written inline, which is also how a date arrives — as its
 * serial.
 */
export type Cell = string | number | null;

export interface BuildXlsxOptions {
  /**
   * Further parts in the archive, the way a real workbook carries a pasted
   * picture or a thumbnail that the sheet reader never opens. Lets a test
   * build a file of a chosen size without a sheet of that size.
   */
  extraParts?: readonly ZipEntry[];
}

/**
 * A single-sheet workbook.
 *
 * Emits the same parts Excel does — `workbook.xml`, its relationships,
 * `sharedStrings.xml` and a worksheet — and omits empty cells entirely, which
 * is the behaviour that makes reading by cell reference necessary.
 */
export async function buildXlsx(
  rows: readonly (readonly Cell[])[],
  options: BuildXlsxOptions = {},
): Promise<Uint8Array> {
  const shared: string[] = [];
  const sharedIndex = new Map<string, number>();

  const indexFor = (value: string): number => {
    const existing = sharedIndex.get(value);
    if (existing !== undefined) return existing;
    const next = shared.length;
    shared.push(value);
    sharedIndex.set(value, next);
    return next;
  };

  const sheetRows = rows
    .map((row, rowIndex) => {
      const cells = row
        .map((cell, columnIndex) => {
          if (cell === null || cell === '') return '';
          const reference = `${columnLetter(columnIndex)}${String(rowIndex + 1)}`;
          if (typeof cell === 'number') {
            return `<c r="${reference}"><v>${String(cell)}</v></c>`;
          }
          return `<c r="${reference}" t="s"><v>${String(indexFor(cell))}</v></c>`;
        })
        .join('');
      return `<row r="${String(rowIndex + 1)}">${cells}</row>`;
    })
    .join('');

  const sharedStrings =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${String(shared.length)}" uniqueCount="${String(shared.length)}">` +
    shared.map((value) => `<si><t>${escapeXml(value)}</t></si>`).join('') +
    `</sst>`;

  return buildZip([
    {
      name: '[Content_Types].xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
    },
    {
      name: 'xl/workbook.xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
        `<sheets><sheet name="Expenses" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
        `</Relationships>`,
    },
    { name: 'xl/sharedStrings.xml', content: sharedStrings },
    {
      name: 'xl/worksheets/sheet1.xml',
      content:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
        `<sheetData>${sheetRows}</sheetData></worksheet>`,
    },
    ...(options.extraParts ?? []),
  ]);
}

/** The serial number Excel stores for a date, so a test can write a date cell. */
export function isoDateToExcelSerial(iso: string): number {
  const milliseconds = Date.parse(`${iso}T00:00:00Z`);
  return Math.round(milliseconds / 86_400_000) + 25569;
}
