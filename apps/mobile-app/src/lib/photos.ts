import { File } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { SaveFormat, manipulateAsync } from 'expo-image-manipulator';

import { confirmTicketAttachment, createTicketAttachment } from '@argaman/api-client';
import type { ApiClient, CreatedAttachment } from '@argaman/api-client';
import type { MobileSupabaseClient } from '@argaman/mobile-core';
import { MAX_UPLOAD_BYTES, TICKET_ATTACHMENTS_BUCKET } from '@argaman/shared-types';

/**
 * The completion photo, from the camera to the bucket.
 *
 * STATE_MACHINES.md section 1 makes a photo mandatory before a ticket can be
 * closed, and OFFLINE_SYNC_SPEC.md section 6 keeps the image on a queue apart
 * from the status change so a slow upload never blocks the work. That shapes
 * the order here:
 *
 *   1. shrink the image, because a modern phone camera produces files too
 *      large to send over a kitchen's worth of signal;
 *   2. register the attachment record — this is the step that satisfies the
 *      state machine, and it is small enough to succeed where an image would
 *      not;
 *   3. upload the bytes to the short-lived URL the server signed;
 *   4. confirm, which is what marks the ticket fully synced.
 *
 * Steps 3 and 4 can fail without undoing step 2. That is deliberate: the
 * technician has done the work and photographed it, and losing that because
 * the upload timed out would be the system's problem becoming theirs.
 */

/**
 * Long edge, in pixels.
 *
 * Enough to show whether a job was done properly, small enough to send from a
 * basement. The original is never uploaded.
 */
const MAX_IMAGE_EDGE = 1600;
const JPEG_QUALITY = 0.7;

export type CaptureOutcome =
  { kind: 'captured'; uri: string } | { kind: 'cancelled' } | { kind: 'denied' };

/**
 * Opens the camera.
 *
 * The system camera rather than a custom one: a technician taking a photo of a
 * cleaned extractor hood needs a shutter button, not a viewfinder this project
 * has to maintain.
 */
export async function capturePhoto(): Promise<CaptureOutcome> {
  const permission = await ImagePicker.requestCameraPermissionsAsync();
  if (!permission.granted) return { kind: 'denied' };

  const result = await ImagePicker.launchCameraAsync({
    mediaTypes: ['images'],
    quality: 1,
    exif: false,
  });

  if (result.canceled) return { kind: 'cancelled' };

  const asset = result.assets[0];
  if (asset === undefined) return { kind: 'cancelled' };

  return { kind: 'captured', uri: asset.uri };
}

/**
 * Opens the phone's gallery (round 2c part ד.7): documentation of a closed
 * item may be a photograph taken earlier — of the fault, of the finished work
 * — not only one taken through the app's camera at the moment of closing.
 */
export async function pickPhoto(): Promise<CaptureOutcome> {
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted) return { kind: 'denied' };

  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    quality: 1,
    exif: false,
  });

  if (result.canceled) return { kind: 'cancelled' };

  const asset = result.assets[0];
  if (asset === undefined) return { kind: 'cancelled' };

  return { kind: 'captured', uri: asset.uri };
}

export interface PreparedPhoto {
  uri: string;
  sizeBytes: number;
  mimeType: 'image/jpeg';
}

/** Resizes and re-encodes, so what leaves the device is predictable. */
export async function preparePhoto(uri: string): Promise<PreparedPhoto> {
  const shrunk = await manipulateAsync(uri, [{ resize: { width: MAX_IMAGE_EDGE } }], {
    compress: JPEG_QUALITY,
    format: SaveFormat.JPEG,
  });

  const file = new File(shrunk.uri);
  const sizeBytes = file.size ?? 0;

  if (sizeBytes > MAX_UPLOAD_BYTES) {
    throw new Error('התמונה גדולה מדי לשליחה.');
  }

  return { uri: shrunk.uri, sizeBytes, mimeType: 'image/jpeg' };
}

export interface UploadResult {
  attachment: CreatedAttachment;
  /**
   * Whether the bytes reached the bucket.
   *
   * False means the record exists and the ticket may be closed, but the image
   * is still on the device — the state OFFLINE_SYNC_SPEC.md section 6 asks the
   * interface to keep visible rather than hide.
   */
  uploaded: boolean;
  /** Why the upload did not finish, when it did not. */
  uploadError: string | null;
}

export interface UploadPhotoInput {
  api: ApiClient;
  supabase: MobileSupabaseClient;
  ticketId: string;
  photo: PreparedPhoto;
  tag: 'before' | 'after' | 'general';
  /** The offline queue key, which doubles as the idempotency key. */
  clientChangeId: string;
}

export async function uploadPhoto(input: UploadPhotoInput): Promise<UploadResult> {
  const attachment = await createTicketAttachment(input.api, input.ticketId, {
    file_name: `${input.tag}.jpg`,
    declared_mime_type: input.photo.mimeType,
    file_size_bytes: input.photo.sizeBytes,
    tag: input.tag,
    client_change_id: input.clientChangeId,
  });

  if (attachment.upload_url === null || attachment.upload_token === null) {
    return {
      attachment,
      uploaded: false,
      uploadError: 'שירות הקבצים אינו זמין. התמונה תישלח מאוחר יותר.',
    };
  }

  try {
    // The device never holds a storage credential; it holds one token, for one
    // key, for a few minutes. `File` implements Blob, so the bytes stream from
    // disk rather than through a base64 string in memory.
    const { error } = await input.supabase.storage
      .from(TICKET_ATTACHMENTS_BUCKET)
      .uploadToSignedUrl(
        attachment.upload_path,
        attachment.upload_token,
        new File(input.photo.uri),
        {
          contentType: input.photo.mimeType,
        },
      );

    if (error !== null) {
      return { attachment, uploaded: false, uploadError: 'ההעלאה נכשלה. התמונה תישלח מאוחר יותר.' };
    }

    await confirmTicketAttachment(input.api, input.ticketId, attachment.id);
    return { attachment, uploaded: true, uploadError: null };
  } catch {
    return { attachment, uploaded: false, uploadError: 'ההעלאה נכשלה. התמונה תישלח מאוחר יותר.' };
  }
}
