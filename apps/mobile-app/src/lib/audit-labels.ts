/**
 * Audit actions, in the words of the thing that happened.
 *
 * Copied from the web's `apps/admin-web/src/lib/labels.ts`: `@argaman/shared-types`
 * has no map for these, and the phone's audit log must read exactly as the
 * web's (DECISIONS.md section 18). Kept as `Record<string, string>` rather
 * than a closed union for the same reason as there: the action is stored as
 * free text in `audit_log`, and an entry written by a future feature should
 * still display as its own action rather than blanking the row. Unknown
 * actions fall through to the raw value via `labelFor`.
 */
export const AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = {
  'site.created': 'נוצר אתר',
  'site.updated': 'עודכן אתר',
  'site.cancelled': 'בוטל אתר',
  'ticket.created': 'נפתחה קריאה',
  'ticket.status_changed': 'שינוי סטטוס קריאה',
  'ticket.cancelled': 'ביטול קריאה',
  'visit.assigned': 'שיבוץ לביקור',
  'visit.unassigned': 'ביטול שיבוץ לביקור',
  'visit.status_changed': 'שינוי סטטוס ביקור',
  'visit.cancelled': 'ביטול ביקור',
  'plan.changed': 'שינוי מסלול',
  'plan.frozen': 'הקפאת מסלול',
  'plan_template.created': 'מסלול חדש במחירון',
  'plan_template.updated': 'עדכון מסלול במחירון',
  'sos.created': 'נפתחה קריאת חירום',
  'sos.claimed': 'לקיחת קריאת חירום',
  'sos.status_changed': 'שינוי סטטוס קריאת חירום',
  'sos.escalated': 'הסלמת קריאת חירום',
  'sos.resolved': 'סגירת קריאת חירום',
  'overage.created': 'נפתחה חריגת זמן',
  'overage.raised': 'דיווח חריגת זמן',
  'overage.approved': 'אישור חריגה',
  'overage.rejected': 'דחיית חריגה',
  'overage.management_reviewed': 'סקירת הנהלה לחריגה',
  'quote.created': 'נפתחה הצעת מחיר',
  'quote.approved': 'אישור הנהלה להצעת מחיר',
  'quote.recorded': 'רישום תוצאת הצעת מחיר',
  'charge.created': 'הונפק חיוב',
  'charge.paid': 'חיוב שולם',
  'credit_note.issued': 'הונפק זיכוי',
  'expense.recorded': 'נרשמה הוצאה',
  'expense.imported': 'ייבוא הוצאות',
  'role.changed': 'שינוי תפקיד',
  'employee.status_changed': 'שינוי מצב עובד',
  'customer_user.disabled': 'השבתת משתמש לקוח',
  'customer_user.enabled': 'הפעלת משתמש לקוח',
  'customer_user.access_changed': 'שינוי הרשאות אתרים',
  'tenant_boundary.override_used': 'שימוש בגישת-על חריגה',
  'tenant_boundary.override_changed': 'הדלקה או כיבוי של גישת-על חריגה',
  'lead.created': 'נוצר ליד',
  'lead.updated': 'עודכנו פרטי ליד',
  'lead.assigned': 'שינוי אחראי לליד',
  'lead.stage_changed': 'שינוי שלב בליד',
  'lead.follow_up_changed': 'שינוי מועד מעקב',
  'lead.won': 'ליד נסגר בהצלחה',
  'lead.lost': 'ליד נסגר ללא עסקה',
  'lead.converted': 'המרת ליד ללקוח',
  'lead.deleted': 'מחיקת ליד',
  'lead.imported': 'ייבוא לידים מה־CRM הזמני',
  'customer.created': 'נוצר לקוח',
  'customer.updated': 'עדכון פרטי לקוח',
  'device_token.registered': 'רישום מכשיר להתראות',
  'device_token.revoked': 'ביטול מכשיר להתראות',
  'employee.invited': 'הזמנת עובד',
  'employee.bootstrapped': 'הקמת מנהל ראשון לסביבה',
  'offline_work.submitted': 'העברת עבודה שלא סונכרנה לטיפול המשרד',
  'offline_work.resolved': 'טיפול בעבודה שלא סונכרנה',
  'customer_user.invited': 'הזמנת משתמש לקוח',
  'identity.password_reset_sent': 'נשלח קישור לאיפוס סיסמה',
  'sos.assigned': 'שיוך טכנאי לקריאת חירום',
};

/**
 * The kinds of record the audit log names, in words (owner instruction 7ז,
 * 2026-09-24). Every `entityType` the server writes; the web holds the same
 * list, and a test holds it to the server.
 */
export const AUDIT_ENTITY_LABELS: Readonly<Record<string, string>> = {
  sites: 'אתר',
  customers: 'לקוח',
  site_plans: 'מסלול של אתר',
  plan_templates: 'מסלול במחירון',
  visits: 'ביקור',
  tickets: 'קריאה',
  sos_requests: 'קריאת חירום',
  time_overages: 'חריגת זמן',
  quotes: 'הצעת מחיר',
  leads: 'ליד',
  lead_import_runs: 'ייבוא לידים',
  charges: 'חיוב',
  credit_notes: 'זיכוי',
  expenses: 'הוצאה',
  excel_import_batches: 'ייבוא הוצאות',
  employees: 'עובד',
  customer_users: 'משתמש לקוח',
  device_tokens: 'מכשיר',
  offline_reconciliation_items: 'עבודה שלא סונכרנה',
};
