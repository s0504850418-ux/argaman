import { businessDate } from '@argaman/business-rules';

/**
 * Duplicate imports: a warning, not a block (DECISIONS.md section 40, owner's
 * part C.4, 2026-09-27).
 *
 * A file identical to one already imported is recognised by its SHA-256. The
 * preview says so in the owner's words — "הקובץ נראה זהה לייבוא מ-<תאריך> על
 * ידי <שם>" — and the import goes ahead only on an explicit confirmation,
 * which is recorded (who and when) and audited. Rows are still protected
 * where the importer protects them (a lead's external id is never imported
 * twice); this is the file-level question a person should answer.
 *
 * Web Crypto, so the same code hashes under Deno and Node.
 */
export async function sha256Hex(...parts: readonly (string | Uint8Array)[]): Promise<string> {
  const encoder = new TextEncoder();
  const chunks = parts.map((part) => (typeof part === 'string' ? encoder.encode(part) : part));
  const length = chunks.reduce((total, chunk) => total + chunk.length + 1, 0);
  const joined = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    joined.set(chunk, offset);
    offset += chunk.length;
    // A separator byte, so ("ab", "c") and ("a", "bc") never hash alike.
    joined[offset] = 0;
    offset += 1;
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', joined);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export interface DuplicateOf {
  id: string;
  imported_at: string;
  imported_by_name: string | null;
}

/** The warning line, in the owner's words. */
export function duplicateWarning(duplicate: DuplicateOf): string {
  const [year, month, day] = businessDate(new Date(duplicate.imported_at)).split('-');
  const by = duplicate.imported_by_name ?? 'משתמש לא ידוע';
  return `הקובץ נראה זהה לייבוא מ-${String(day)}/${String(month)}/${String(year)} על ידי ${by}.`;
}
