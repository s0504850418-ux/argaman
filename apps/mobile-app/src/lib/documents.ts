import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';

import { EXPENSE_IMPORT_MIME_TYPES, MAX_UPLOAD_BYTES } from '@argaman/shared-types';

/**
 * Choosing a file on the phone, for the two imports the web already has
 * (owner instruction 9, 2026-09-24): the temporary CRM's CSV files and the
 * expenses workbook.
 *
 * `copyToCacheDirectory` is what makes the chosen file readable afterwards:
 * Android hands the picker a content URI the app may not open twice, and the
 * copy is an ordinary file `expo-file-system` can stream or read. Nothing is
 * kept after the screen is done with it.
 */

export interface PickedDocument {
  uri: string;
  name: string;
  /** Null when the system did not say. */
  sizeBytes: number | null;
  /** What the system declared, which Android often leaves generic. */
  mimeType: string | null;
}

/**
 * CSV as Android and the file managers on it tend to label it. The picker
 * filters by type, and a CSV declared as `application/octet-stream` would
 * otherwise be greyed out in the list.
 */
export const CSV_PICKER_TYPES = [
  'text/csv',
  'text/comma-separated-values',
  'application/csv',
  'application/vnd.ms-excel',
  'text/plain',
  'application/octet-stream',
];

/** The expenses workbook: what the bucket accepts, plus the generic label. */
export const WORKBOOK_PICKER_TYPES = [...EXPENSE_IMPORT_MIME_TYPES, 'application/octet-stream'];

/** One file, or null when the person backed out of the picker. */
export async function pickDocument(types: readonly string[]): Promise<PickedDocument | null> {
  const result = await DocumentPicker.getDocumentAsync({
    type: [...types],
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled) return null;
  const asset = result.assets[0];
  if (asset === undefined) return null;
  return {
    uri: asset.uri,
    name: asset.name,
    sizeBytes: asset.size ?? null,
    mimeType: asset.mimeType ?? null,
  };
}

/** A picked file's text, for the CSV import, which the API takes as text like the web sends. */
export async function readDocumentText(document: PickedDocument): Promise<string> {
  return new File(document.uri).text();
}

/** A picked file's size, from the picker or, failing that, from the file itself. */
export function documentSize(document: PickedDocument): number {
  return document.sizeBytes ?? new File(document.uri).size;
}

/** Whether a file is small enough for the upload limit every upload shares. */
export function withinUploadLimit(document: PickedDocument): boolean {
  return documentSize(document) <= MAX_UPLOAD_BYTES;
}

/**
 * The declared type for the expenses workbook, as the web's `mimeTypeFor`
 * decides it: the system's own when it is one the bucket accepts, otherwise by
 * the file's extension.
 */
export function workbookMimeType(document: PickedDocument): string {
  const declared = document.mimeType ?? '';
  if ((EXPENSE_IMPORT_MIME_TYPES as readonly string[]).includes(declared)) return declared;
  const name = document.name.toLowerCase();
  if (name.endsWith('.csv')) return 'text/csv';
  if (name.endsWith('.xls')) return 'application/vnd.ms-excel';
  return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
}
