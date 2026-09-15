/**
 * Just enough ZIP to read an `.xlsx`.
 *
 * An Office Open XML workbook is a ZIP archive of XML parts, so reading one
 * means reading a ZIP. There is no ZIP reader in either runtime's standard
 * library and no dependency available offline, so this is the smallest correct
 * one: read the central directory, find the entries by name, inflate them.
 *
 * Built on `DecompressionStream`, which is a web standard present in both Node
 * and Deno — the same code runs under the Edge Function and under the test
 * suite, which is the whole reason `server-core` has no runtime dependencies.
 *
 * Deliberately narrow. It reads; it never writes. It handles the two
 * compression methods a spreadsheet actually uses — stored and deflate — and
 * refuses anything else by name rather than by producing nonsense. ZIP64 is
 * refused too: a workbook of expenses that needs more than four gigabytes is
 * not a workbook, it is a mistake.
 */

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_FILE_HEADER = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;

const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

/** The marker ZIP64 puts in a 32-bit field it cannot represent. */
const ZIP64_SENTINEL = 0xffffffff;

export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

interface CentralEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

function readUint16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8);
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

/**
 * Finds the end-of-central-directory record.
 *
 * Scanned backwards because the record sits at the very end, after an optional
 * comment of up to 64KB. There is no field saying where it starts — the format
 * genuinely requires searching for it.
 */
function findEndOfCentralDirectory(bytes: Uint8Array): number {
  const minimumRecord = 22;
  const searchFrom = Math.max(0, bytes.length - (minimumRecord + 0xffff));

  for (let offset = bytes.length - minimumRecord; offset >= searchFrom; offset -= 1) {
    if (readUint32(bytes, offset) === END_OF_CENTRAL_DIRECTORY) return offset;
  }

  throw new ZipFormatError('הקובץ אינו קובץ ZIP תקין.');
}

function readCentralDirectory(bytes: Uint8Array): Map<string, CentralEntry> {
  const eocd = findEndOfCentralDirectory(bytes);
  const entryCount = readUint16(bytes, eocd + 10);
  const directoryOffset = readUint32(bytes, eocd + 16);

  if (directoryOffset === ZIP64_SENTINEL || entryCount === 0xffff) {
    throw new ZipFormatError('קובץ ZIP64 אינו נתמך.');
  }

  const decoder = new TextDecoder('utf-8');
  const entries = new Map<string, CentralEntry>();
  let offset = directoryOffset;

  for (let index = 0; index < entryCount; index += 1) {
    if (readUint32(bytes, offset) !== CENTRAL_FILE_HEADER) {
      throw new ZipFormatError('מבנה ה-ZIP פגום.');
    }

    const method = readUint16(bytes, offset + 10);
    const compressedSize = readUint32(bytes, offset + 20);
    const uncompressedSize = readUint32(bytes, offset + 24);
    const nameLength = readUint16(bytes, offset + 28);
    const extraLength = readUint16(bytes, offset + 30);
    const commentLength = readUint16(bytes, offset + 32);
    const localHeaderOffset = readUint32(bytes, offset + 42);

    if (compressedSize === ZIP64_SENTINEL || uncompressedSize === ZIP64_SENTINEL) {
      throw new ZipFormatError('קובץ ZIP64 אינו נתמך.');
    }

    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    entries.set(name, { name, method, compressedSize, uncompressedSize, localHeaderOffset });

    offset += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  // Fed through a stream rather than a Blob: Blob's part type differs between
  // the Node and Deno lib definitions, and this file has to compile as one
  // thing for both runtimes.
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });

  // The two libs disagree on DecompressionStream's writable type (Deno's says
  // BufferSource, which its pipeThrough then refuses to accept Uint8Array
  // for). At runtime both take a Uint8Array; the cast states only that.
  const decompression = new DecompressionStream('deflate-raw') as unknown as TransformStream<
    Uint8Array,
    Uint8Array
  >;
  const inflated = await new Response(source.pipeThrough(decompression)).arrayBuffer();
  return new Uint8Array(inflated);
}

export interface ZipArchive {
  /** Entry names, in central-directory order. */
  names: () => string[];
  has: (name: string) => boolean;
  /** The entry's bytes, inflated. Throws when the entry is absent. */
  read: (name: string) => Promise<Uint8Array>;
  readText: (name: string) => Promise<string>;
}

export function openZip(bytes: Uint8Array): ZipArchive {
  const entries = readCentralDirectory(bytes);
  const decoder = new TextDecoder('utf-8');

  const read = async (name: string): Promise<Uint8Array> => {
    const entry = entries.get(name);
    if (entry === undefined) {
      throw new ZipFormatError(`הרכיב ${name} חסר בקובץ.`);
    }

    // The local header repeats the name and extra fields, and its extra field
    // length may differ from the central directory's — so the data offset is
    // computed from the local header rather than assumed.
    const local = entry.localHeaderOffset;
    if (readUint32(bytes, local) !== LOCAL_FILE_HEADER) {
      throw new ZipFormatError('מבנה ה-ZIP פגום.');
    }
    const nameLength = readUint16(bytes, local + 26);
    const extraLength = readUint16(bytes, local + 28);
    const start = local + 30 + nameLength + extraLength;
    const data = bytes.subarray(start, start + entry.compressedSize);

    if (entry.method === METHOD_STORED) return data;
    if (entry.method === METHOD_DEFLATE) return inflateRaw(data);
    throw new ZipFormatError(`שיטת דחיסה ${String(entry.method)} אינה נתמכת.`);
  };

  return {
    names: () => [...entries.keys()],
    has: (name) => entries.has(name),
    read,
    readText: async (name) => decoder.decode(await read(name)),
  };
}
