import { API_ERROR_CODES } from '@argaman/shared-types';
import type { RequestContext } from '@argaman/shared-types';
import { registerDeviceTokenSchema, revokeDeviceTokenSchema } from '@argaman/shared-validation';
import type { RegisterDeviceTokenInput, RevokeDeviceTokenInput } from '@argaman/shared-validation';

import { assertAuthorized } from '../authorization.ts';
import { AUDIT_ACTIONS, writeAuditEntry } from '../audit.ts';
import { listDeviceTokens, registerDeviceToken, revokeDeviceToken } from '../device-tokens.ts';
import type { DeviceOwner } from '../device-tokens.ts';
import { ApiError } from '../errors.ts';
import { success } from '../http.ts';
import { toIsoString } from '../pagination.ts';
import type { RouteDefinition } from '../router.ts';

/**
 * Registering the handset in your own pocket.
 *
 * Three endpoints and one rule: **the owner is whoever is calling.** No
 * request body here names an actor, no endpoint takes an owner parameter, and
 * every query is scoped to the caller in its WHERE clause rather than checked
 * beforehand. There is therefore no shape of request that registers or revokes
 * somebody else's device, at any role, on either side of the matrix.
 *
 * The token itself never appears in a response. It is a bearer value for the
 * push provider, and a list endpoint that echoed one back would turn "show me
 * my devices" into a way to harvest them.
 */

function ownerOf(context: RequestContext): DeviceOwner {
  return context.actor.kind === 'employee'
    ? { type: 'employee', id: context.actor.employeeId }
    : { type: 'customer_user', id: context.actor.customerUserId };
}

function assertMayManage(context: RequestContext): void {
  assertAuthorized({
    actor: context.actor,
    tenant: context.tenant,
    resource: 'device_tokens',
    action: 'manage',
    // Own-scope, and always own: the handler cannot address anybody else's
    // row, so the record under consideration is the caller's by construction.
    ownership: { isOwnRecord: true },
  });
}

export const listDeviceTokensRoute: RouteDefinition<never, never> = {
  method: 'GET',
  pattern: '/device-tokens',
  handle: async ({ context, database, meta }) => {
    assertMayManage(context);

    const devices = await listDeviceTokens(database, ownerOf(context));

    return {
      status: 200,
      body: {
        success: true,
        data: {
          items: devices.map((device) => ({
            id: device.id,
            platform: device.platform,
            device_name: device.device_name,
            app_version: device.app_version,
            last_seen_at: toIsoString(device.last_seen_at),
            created_at: toIsoString(device.created_at),
          })),
        },
        meta: { ...meta, next_cursor: null },
      },
    };
  },
};

export const registerDeviceTokenRoute: RouteDefinition<RegisterDeviceTokenInput, never> = {
  method: 'POST',
  pattern: '/device-tokens',
  bodySchema: registerDeviceTokenSchema,
  handle: async ({ context, database, body, meta }) => {
    assertMayManage(context);
    const owner = ownerOf(context);

    const outcome = await database.transaction(async (tx) => {
      const registered = await registerDeviceToken(tx, {
        owner,
        token: body.token,
        platform: body.platform,
        deviceName: body.device_name,
        appVersion: body.app_version,
      });

      /*
       * Only a reassignment is audited.
       *
       * An app registering its token on every launch is not an event anybody
       * needs to find later, and writing one would bury the entries that
       * matter under thousands that do not. A token moving from one person to
       * another is different: that is a device changing hands, and it is
       * exactly what somebody would want to see when a notification reached
       * the wrong pocket.
       */
      if (registered.reassigned) {
        await writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.DEVICE_TOKEN_REGISTERED,
          entityType: 'device_tokens',
          entityId: registered.id,
          // Both ends of the hand-over. "Whose pocket was this in before" is
          // the question the entry exists to answer, and the new owner alone
          // does not answer it.
          previousValue:
            registered.previousOwner === null
              ? null
              : {
                  owner_type: registered.previousOwner.type,
                  owner_id: registered.previousOwner.id,
                },
          newValue: { owner_type: owner.type, owner_id: owner.id, reassigned: true },
        });
      }

      return registered;
    });

    return {
      status: 201,
      body: success({ id: outcome.id, platform: body.platform }, meta),
    };
  },
};

export const revokeDeviceTokenRoute: RouteDefinition<RevokeDeviceTokenInput, never> = {
  method: 'POST',
  pattern: '/device-tokens/revoke',
  bodySchema: revokeDeviceTokenSchema,
  handle: async ({ context, database, body, meta }) => {
    assertMayManage(context);
    const owner = ownerOf(context);

    const revoked = await database.transaction(async (tx) => {
      const done = await revokeDeviceToken(tx, owner, body.token);
      if (done) {
        await writeAuditEntry(tx, context, {
          action: AUDIT_ACTIONS.DEVICE_TOKEN_REVOKED,
          entityType: 'device_tokens',
          entityId: null,
          newValue: { owner_type: owner.type, owner_id: owner.id },
        });
      }
      return done;
    });

    if (!revoked) {
      // Not found rather than forbidden: somebody else's token and a token
      // that never existed must be indistinguishable, or this endpoint becomes
      // a way to ask whether a given token is registered.
      throw new ApiError(API_ERROR_CODES.NOT_FOUND, 'המכשיר לא נמצא.');
    }

    return { status: 200, body: success({ revoked: true }, meta) };
  },
};

export const deviceTokenRoutes = [
  listDeviceTokensRoute,
  registerDeviceTokenRoute,
  revokeDeviceTokenRoute,
];
