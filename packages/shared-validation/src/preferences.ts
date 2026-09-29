import { z } from 'zod';

/**
 * The signed-in employee's own account state, set by themselves alone.
 *
 * Two independent, optional fields on one endpoint because DECISIONS.md §8's
 * round added no new routes: the demo-data switch (section 42), and the
 * declaration that the forced first-sign-in password change is done, which
 * clears `must_change_password`. At least one must be sent — an empty PATCH
 * asks for nothing.
 */
export const updateMyPreferencesSchema = z
  .object({
    /** "הצג נתוני הדגמה": false leaves demonstration rows out of every list and summary. */
    show_demo_data: z.boolean().optional(),
    /**
     * "בחרתי סיסמה חדשה": the client has just changed the password with the
     * person's own Supabase session, and the initial-password flag may come
     * down. Only `true` is a value — nothing a client sends may raise the
     * flag; only management's initial-password operations do that.
     */
    password_was_changed: z.literal(true).optional(),
  })
  .refine(
    (value) => value.show_demo_data !== undefined || value.password_was_changed !== undefined,
    'לא נשלחה אף העדפה לעדכון.',
  );

export type UpdateMyPreferencesInput = z.infer<typeof updateMyPreferencesSchema>;
