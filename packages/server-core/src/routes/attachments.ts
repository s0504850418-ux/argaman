import {
  API_ERROR_CODES,
  MAX_UPLOAD_BYTES,
  TICKET_ATTACHMENTS_BUCKET,
  asBranded,
} from '@argaman/shared-types';
import type { RequestContext, SiteId } from '@argaman/shared-types';
import { createTicketAttachmentSchema } from '@argaman/shared-validation';
import type { CreateTicketAttachmentInput } from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import type { SqlExecutor } from '../database.ts';
import { ApiError } from '../errors.ts';
import { matchesDeclaredMimeType } from '../file-signatures.ts';
import { success } from '../http.ts';
import { isAttachedToTicket, loadTicket } from '../repositories.ts';
import type { RouteDefinition } from '../router.ts';
import { SIGNED_DOWNLOAD_TTL_SECONDS } from '../storage.ts';

/**
 * Ticket attachments.
 *
 * The metadata row and the binary are created separately on purpose. A
 * technician photographing completed work may have no connectivity: the record
 * is created immediately so the mandatory-photo rule can be satisfied, and the
 * image follows through the photo queue, which
 * OFFLINE_SYNC_SPEC.md section 6 keeps apart from the data queue so a slow
 * upload never blocks a status change.
 *
 * The response carries the storage key the client uploads to. Objects are
 * private; reads happen through short-lived signed URLs issued after an
 * authorization check, and there is no public URL anywhere in the system.
 */

/**
 * Storage keys are generated here, never taken from the client.
 *
 * Doc 2 section 19.8 requires safe file names. Using the original would let a
 * caller pick the path, which is both a traversal risk and a collision
 * waiting to happen between two photos called image.jpg.
 */
function storageKeyFor(ticketId: string, attachmentId: string, mimeType: string): string {
  const extension = EXTENSION_BY_MIME[mimeType] ?? 'bin';
  return `tickets/${ticketId}/${attachmentId}.${extension}`;
}

const EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/heic': 'heic',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};

/**
 * The attachment a photo's client_change_id already made, or null.
 *
 * Only this caller's photo on this ticket counts as "the same photo". The same
 * id on another ticket, or from another person, is a client reusing an id it
 * should not, and is refused rather than answered with somebody else's
 * record; a record deleted since is gone, and is not handed back.
 */
async function existingForChange(
  sql: SqlExecutor,
  context: RequestContext,
  ticketId: string,
  clientChangeId: string | null | undefined,
): Promise<{ id: string; file_path: string; upload_status: string; tag: string } | null> {
  if (clientChangeId === null || clientChangeId === undefined) return null;

  const rows = await sql.query<{
    id: string;
    ticket_id: string;
    file_path: string;
    upload_status: string;
    tag: string;
    uploaded_by_employee_id: string | null;
    uploaded_by_customer_user_id: string | null;
    deleted_at: Date | null;
  }>(
    `select id, ticket_id, file_path, upload_status::text as upload_status, tag::text as tag,
            uploaded_by_employee_id, uploaded_by_customer_user_id, deleted_at
       from public.ticket_attachments
      where client_change_id = $1`,
    [clientChangeId],
  );
  const found = rows[0];
  if (found === undefined) return null;

  const sameUploader =
    context.actor.kind === 'employee'
      ? found.uploaded_by_employee_id === context.actor.employeeId
      : found.uploaded_by_customer_user_id === context.actor.customerUserId;
  if (found.ticket_id !== ticketId || !sameUploader) {
    throw new ApiError(
      API_ERROR_CODES.IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD,
      'המזהה שנשלח כבר שימש לקובץ אחר.',
      { field: 'client_change_id' },
    );
  }
  if (found.deleted_at !== null) {
    throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הקובץ המצורף נמחק.');
  }
  return found;
}

export const createTicketAttachmentRoute: RouteDefinition<CreateTicketAttachmentInput, never> = {
  method: 'POST',
  pattern: '/tickets/:id/attachments',
  bodySchema: createTicketAttachmentSchema,
  idempotent: true,
  handle: async ({ context, database, storage, body, params, meta }) => {
    const ticket = await loadTicket(database, params['id']!);
    const isAttached = await isAttachedToTicket(database, context, ticket);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'tickets',
      // Attaching evidence to a ticket is part of working it, so it is gated
      // by the same authority as changing its status rather than by a weaker
      // read permission.
      action: context.actor.kind === 'customer_user' ? 'create' : 'update_status',
      siteId: asBranded<SiteId>(ticket.site_id),
      ownership: { isOwnRecord: isAttached },
    });

    if (body.file_size_bytes > MAX_UPLOAD_BYTES) {
      throw new ApiError(API_ERROR_CODES.FILE_TOO_LARGE, 'הקובץ גדול מדי.', {
        field: 'file_size_bytes',
      });
    }

    const again = await existingForChange(database, context, ticket.id, body.client_change_id);
    if (again !== null) {
      /*
       * The same photo, registered before, and no longer a replay: its
       * idempotency record is pruned after 24 hours, and a photo whose bytes
       * kept failing is still in the phone's queue then. Inserting again hit
       * the unique client_change_id and answered 500 on every attempt, for
       * ever. The record already exists, so it is answered with that record
       * and a freshly signed upload URL — the old one lives two hours — and
       * the photo can still arrive.
       */
      const upload =
        storage === null
          ? null
          : await storage.createSignedUploadUrl(
              TICKET_ATTACHMENTS_BUCKET,
              again.file_path,
              body.declared_mime_type,
            );
      return {
        status: 201,
        body: success(
          {
            id: again.id,
            ticket_id: ticket.id,
            upload_path: again.file_path,
            upload_url: upload?.url ?? null,
            upload_token: upload?.token ?? null,
            upload_status: again.upload_status,
            tag: again.tag,
          },
          meta,
        ),
      };
    }

    const created = await database.transaction(async (tx) => {
      const rows = await tx.query<{ id: string }>(
        `insert into public.ticket_attachments
           (ticket_id, uploaded_by_customer_user_id, uploaded_by_employee_id,
            file_path, file_type, file_size_bytes, tag, upload_status, client_change_id)
         values ($1, $2, $3, $4, $5, $6, $7, 'pending', $8)
         returning id`,
        [
          ticket.id,
          context.actor.kind === 'customer_user' ? context.actor.customerUserId : null,
          context.actor.kind === 'employee' ? context.actor.employeeId : null,
          // Placeholder, replaced below now that the id exists.
          `tickets/${ticket.id}/pending`,
          body.declared_mime_type,
          body.file_size_bytes,
          body.tag,
          body.client_change_id ?? null,
        ],
      );

      const attachmentId = rows[0]!.id;
      const filePath = storageKeyFor(ticket.id, attachmentId, body.declared_mime_type);

      await tx.query(`update public.ticket_attachments set file_path = $2 where id = $1`, [
        attachmentId,
        filePath,
      ]);

      return { id: attachmentId, file_path: filePath };
    });

    /*
     * The signed upload URL travels with the record.
     *
     * Issuing it here, after the authorization check that just ran, is what
     * keeps the bucket private and the permission matrix in one place: the
     * device never holds credentials that let it write to storage on its own
     * account, only a short-lived URL for this one key.
     *
     * A deployment with no storage configured still creates the record. The
     * record is what STATE_MACHINES.md section 1 requires to close a ticket,
     * and refusing it because the bytes have nowhere to go would block the
     * work rather than the upload.
     */
    const upload =
      storage === null
        ? null
        : await storage.createSignedUploadUrl(
            TICKET_ATTACHMENTS_BUCKET,
            created.file_path,
            body.declared_mime_type,
          );

    return {
      status: 201,
      body: success(
        {
          id: created.id,
          ticket_id: ticket.id,
          // The storage key. Generated server-side, never taken from the client.
          upload_path: created.file_path,
          upload_url: upload?.url ?? null,
          upload_token: upload?.token ?? null,
          upload_status: 'pending',
          tag: body.tag,
        },
        meta,
      ),
    };
  },
};

/**
 * Confirms that the bytes actually arrived.
 *
 * Until this runs, a "done" ticket is not fully synced: the record exists and
 * the state machine is satisfied, but the evidence is still on the device.
 * OFFLINE_SYNC_SPEC.md section 6 asks the interface to show that distinction,
 * which it can only do if the server tracks it.
 */
export const confirmTicketAttachmentRoute: RouteDefinition<never, never> = {
  method: 'POST',
  pattern: '/tickets/:id/attachments/:attachmentId/confirm',
  handle: async ({ context, database, storage, params, meta }) => {
    const ticket = await loadTicket(database, params['id']!);
    const isAttached = await isAttachedToTicket(database, context, ticket);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'tickets',
      action: context.actor.kind === 'customer_user' ? 'create' : 'update_status',
      siteId: asBranded<SiteId>(ticket.site_id),
      ownership: { isOwnRecord: isAttached },
    });

    const pending = await database.query<{ id: string; file_path: string; file_type: string }>(
      `select id, file_path, file_type
         from public.ticket_attachments
        where id = $1 and ticket_id = $2 and deleted_at is null`,
      [params['attachmentId'], ticket.id],
    );
    const attachment = pending[0];
    if (attachment === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הקובץ המצורף לא נמצא.');
    }

    /*
     * Real, byte-level inspection — not the client's word for it.
     *
     * `declared_mime_type` was validated on POST against an allowlist, but
     * that only checks the string a client sent, never the bytes it
     * uploaded. This is the first point the server can see the bytes: a
     * deployment with no storage configured has nothing to read, so it
     * keeps the prior behaviour and trusts the declaration (the same
     * graceful-degradation the upload route already applies).
     */
    if (storage !== null) {
      let bytes: Uint8Array;
      try {
        bytes = await storage.readObject(TICKET_ATTACHMENTS_BUCKET, attachment.file_path);
      } catch {
        // The signed upload URL's PUT never landed (still in flight, dropped,
        // or never sent) — a clean, retryable refusal, not a crash. The row
        // stays 'pending': a client that finishes the upload can confirm again.
        throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הקובץ שהועלה לא נמצא באחסון.');
      }
      if (!matchesDeclaredMimeType(bytes, attachment.file_type)) {
        await database.query(
          `update public.ticket_attachments set upload_status = 'failed' where id = $1`,
          [attachment.id],
        );
        throw new ApiError(
          API_ERROR_CODES.UNSUPPORTED_FILE_TYPE,
          'הקובץ שהועלה אינו מהסוג שהוצהר עליו.',
          { field: 'declared_mime_type' },
        );
      }
    }

    const rows = await database.query<{ id: string; upload_status: string }>(
      `update public.ticket_attachments
          set upload_status = 'uploaded', uploaded_at = now()
        where id = $1
        returning id, upload_status::text as upload_status`,
      [attachment.id],
    );

    return { status: 200, body: success(rows[0]!, meta) };
  },
};

/**
 * A short-lived link to one attachment's bytes.
 *
 * Objects are private and there is no public URL anywhere in the system, so
 * this is the only way to see a photo — and it runs the same read
 * authorization the ticket itself does, every time. A link that outlived the
 * permission that produced it would be a permission that cannot be revoked,
 * so it expires in minutes.
 */
export const getTicketAttachmentUrlRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/tickets/:id/attachments/:attachmentId/url',
  handle: async ({ context, database, storage, params, meta }) => {
    const ticket = await loadTicket(database, params['id']!);
    const isAttached = await isAttachedToTicket(database, context, ticket);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'tickets',
      action: 'read',
      siteId: asBranded<SiteId>(ticket.site_id),
      ownership: { isOwnRecord: isAttached },
    });

    const rows = await database.query<{ file_path: string; upload_status: string }>(
      `select file_path, upload_status::text as upload_status
         from public.ticket_attachments
        where id = $1 and ticket_id = $2 and deleted_at is null`,
      [params['attachmentId'], ticket.id],
    );

    const attachment = rows[0];
    if (attachment === undefined) {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הקובץ המצורף לא נמצא.');
    }

    // A record whose bytes never arrived has nothing to link to. Saying so is
    // more useful than a URL that 404s at the storage layer.
    if (attachment.upload_status !== 'uploaded') {
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'הקובץ עדיין לא הועלה.');
    }

    if (storage === null) {
      throw new ApiError(API_ERROR_CODES.INTERNAL_ERROR, 'שירות הקבצים אינו זמין כרגע.', {
        cause: 'no storage port configured',
      });
    }

    const url = await storage.createSignedDownloadUrl(
      TICKET_ATTACHMENTS_BUCKET,
      attachment.file_path,
      SIGNED_DOWNLOAD_TTL_SECONDS,
    );

    return {
      status: 200,
      body: success({ url, expires_in: SIGNED_DOWNLOAD_TTL_SECONDS }, meta),
    };
  },
};

export const listTicketAttachmentsRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/tickets/:id/attachments',
  handle: async ({ context, database, params, meta }) => {
    const ticket = await loadTicket(database, params['id']!);
    const isAttached = await isAttachedToTicket(database, context, ticket);

    assertAuthorized({
      actor: context.actor,
      tenant: context.tenant,
      resource: 'tickets',
      action: 'read',
      siteId: asBranded<SiteId>(ticket.site_id),
      ownership: { isOwnRecord: isAttached },
    });

    const rows = await database.query<{
      id: string;
      file_path: string;
      file_type: string;
      file_size_bytes: string;
      tag: string;
      upload_status: string;
      created_at: Date;
    }>(
      `select id, file_path, file_type, file_size_bytes, tag::text as tag,
              upload_status::text as upload_status, created_at
         from public.ticket_attachments
        where ticket_id = $1 and deleted_at is null
        order by created_at`,
      [ticket.id],
    );

    return {
      status: 200,
      body: {
        success: true,
        data: {
          items: rows.map((row) => ({
            id: row.id,
            // The storage key, not a URL. A signed URL is issued on demand by
            // the download endpoint, after its own authorization check.
            storage_key: row.file_path,
            file_type: row.file_type,
            file_size_bytes: Number(row.file_size_bytes),
            tag: row.tag,
            upload_status: row.upload_status,
            created_at: row.created_at.toISOString(),
          })),
        },
        meta: { ...meta, next_cursor: null },
      },
    };
  },
};

export const attachmentRoutes = [
  createTicketAttachmentRoute,
  confirmTicketAttachmentRoute,
  getTicketAttachmentUrlRoute,
  listTicketAttachmentsRoute,
];
