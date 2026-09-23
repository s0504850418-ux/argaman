import type { FollowUpBucket } from '@argaman/api-client';
import type { ImportBatchStatus } from '@argaman/shared-types';

/**
 * The CRM words the web keeps in its own files and `@argaman/shared-types`
 * does not carry. Copied rather than imported: the phone does not depend on
 * `apps/admin-web`, and the wording has to stay the web's so the owner reads
 * the same status on both (DECISIONS.md section 18).
 */

/** An import run's state, from `IMPORT_STATUS_LABELS` in `apps/admin-web/src/lib/labels.ts`. */
export const IMPORT_STATUS_LABELS: Readonly<Record<ImportBatchStatus, string>> = {
  uploaded: 'הועלה',
  validated: 'עבר בדיקה',
  previewed: 'בתצוגה מקדימה',
  confirmed: 'אושר',
  imported: 'יובא',
  failed: 'נכשל',
};

/** Where a follow-up falls, from `FOLLOW_UP_BUCKET_LABELS` in `apps/admin-web/src/lib/crm.ts`. */
export const FOLLOW_UP_BUCKET_LABELS: Readonly<Record<FollowUpBucket, string>> = {
  none: 'אין מעקב',
  overdue: 'באיחור',
  today: 'להיום',
  scheduled: 'מתוכנן',
};
