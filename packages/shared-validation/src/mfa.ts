import { z } from 'zod';

/**
 * The second factor's own endpoints (Doc 2 §19.2).
 *
 * Nothing here carries a TOTP code or a TOTP secret: enrolment and the
 * challenge happen between the person's session and Supabase Auth directly.
 * The one secret that does cross this API is a recovery code, and only inward
 * — it is checked against a stored hash and never echoed back.
 */

/**
 * A recovery code as a person types it.
 *
 * Deliberately loose on format — spaces, dashes, lower case and the letters a
 * person confuses with digits are all normalised by the server — and tight on
 * length, so a pasted paragraph is refused before any hashing is spent on it.
 */
export const redeemRecoveryCodeSchema = z.object({
  code: z.string().trim().min(1, 'יש להקליד קוד שחזור.').max(64, 'קוד השחזור ארוך מדי.'),
});

export type RedeemRecoveryCodeInput = z.infer<typeof redeemRecoveryCodeSchema>;

/**
 * New recovery codes, and resetting somebody else's second factor: no body.
 * The account is the caller's own or the one in the path, never one named in
 * the request.
 */
export const noMfaBodySchema = z.object({});

export type NoMfaBodyInput = z.infer<typeof noMfaBodySchema>;
