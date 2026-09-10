/**
 * The object store, as a port.
 *
 * Attachments are private objects. Nothing in this system ever hands out a
 * public URL: a client receives a short-lived signed URL, and only after the
 * same authorization check that governs the ticket the object belongs to.
 *
 * A port rather than a direct dependency, for the same reason the database is
 * one — `@argaman/server-core` is plain TypeScript that has to run under Deno
 * in the Edge Function and under Node in the test suite. The vendor call lives
 * in the Deno entrypoint alone.
 *
 * Uploads go to a signed URL rather than straight from the device to the
 * bucket. API_CONTRACTS.md section 1 keeps business-sensitive operations
 * behind the API layer, and letting a client write to storage on its own
 * credentials would put a second, weaker copy of the permission matrix in the
 * bucket's policies.
 */

export interface SignedUpload {
  /** Where to PUT the bytes. Valid for a short window and for this key only. */
  url: string;
  /**
   * Vendor upload token, when the vendor uses one instead of embedding
   * credentials in the URL. Supabase Storage does; S3 does not.
   */
  token: string | null;
}

export interface StoragePort {
  createSignedUploadUrl: (
    bucket: string,
    key: string,
    contentType: string,
  ) => Promise<SignedUpload>;
  createSignedDownloadUrl: (
    bucket: string,
    key: string,
    expiresInSeconds: number,
  ) => Promise<string>;
  /**
   * Reads an object back into memory.
   *
   * Needed because an uploaded workbook has to be parsed server-side: Doc 2
   * section 12 forbids a spreadsheet reaching the tables directly, so
   * something trusted must open it, and that something cannot be the browser
   * that uploaded it.
   */
  readObject: (bucket: string, key: string) => Promise<Uint8Array>;
}

/** How long a download link stays valid. Long enough to open, short enough to be useless if it leaks. */
export const SIGNED_DOWNLOAD_TTL_SECONDS = 300;

/** Re-exported so the Deno entrypoint has one import for its storage needs. */
export { EXPENSE_IMPORTS_BUCKET, TICKET_ATTACHMENTS_BUCKET } from '@argaman/shared-types';
