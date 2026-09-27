import { z } from 'zod';

/** The signed-in employee's own display preferences (DECISIONS.md section 42). */
export const updateMyPreferencesSchema = z.object({
  /** "הצג נתוני הדגמה": false leaves demonstration rows out of every list and summary. */
  show_demo_data: z.boolean(),
});

export type UpdateMyPreferencesInput = z.infer<typeof updateMyPreferencesSchema>;
