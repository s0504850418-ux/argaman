import { z } from 'zod';

import { DEVICE_PLATFORMS } from '@argaman/shared-types';

import { optionalText } from './primitives.ts';

/**
 * The push registry, from the client's side.
 *
 * What a client sends is deliberately thin: the token the operating system
 * gave it, which platform it is, and enough to tell two of somebody's devices
 * apart in a support call. No advertising identifier, no location, no unique
 * hardware id — none of which push needs and all of which would be a reason to
 * explain this table to somebody one day.
 *
 * The registry itself is server-owned. A client never says who a token belongs
 * to; the server knows who is calling.
 */

/**
 * A provider token.
 *
 * Bounded but otherwise unparsed: APNs, FCM and Web Push all produce different
 * shapes, and a pattern written against today's would silently reject a device
 * the day a provider lengthens theirs.
 */
const tokenSchema = z
  .string()
  .trim()
  .min(8, 'מזהה המכשיר אינו תקין.')
  .max(4096, 'מזהה המכשיר ארוך מדי.');

export const registerDeviceTokenSchema = z.object({
  token: tokenSchema,
  platform: z.enum(DEVICE_PLATFORMS),
  device_name: optionalText(120),
  app_version: optionalText(40),
});

export type RegisterDeviceTokenInput = z.infer<typeof registerDeviceTokenSchema>;

export const revokeDeviceTokenSchema = z.object({
  token: tokenSchema,
});

export type RevokeDeviceTokenInput = z.infer<typeof revokeDeviceTokenSchema>;
