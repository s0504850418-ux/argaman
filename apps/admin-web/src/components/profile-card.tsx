import {
  Card,
  Field,
  FieldGrid,
  FormCard,
  FormError,
  FormSuccess,
  HiddenField,
  Note,
  PageHeader,
  SubmitButton,
  TextField,
} from '@/components/ui';
import { saveOwnProfile, sendOwnPasswordReset } from '@/lib/profile-actions';

/**
 * "פרופיל" (fix run 2026-10-01, finding 13): the same card for every role
 * on both shells — who is signed in, editing one's own name and telephone,
 * and the password link. The sign-in email is read-only territory: it moves
 * only through the office's identity operations, and the card says so.
 */
export function ProfileCard({
  name,
  roleLabel,
  back,
  error,
  done,
  resetSent,
}: {
  name: string;
  roleLabel: string;
  /** This page's own path, so the actions return here. */
  back: string;
  error?: string | undefined;
  done?: boolean;
  resetSent?: boolean;
}) {
  return (
    <>
      <PageHeader title="פרופיל" description="הפרטים שלך, והדרך לעדכן אותם." />

      <FormError code={error} />
      <FormSuccess
        message={
          resetSent === true
            ? 'הקישור לבחירת סיסמה חדשה נשלח לכתובת הדוא״ל שלך.'
            : done === true
              ? 'הפרופיל נעודכן.'
              : undefined
        }
      />

      <Card>
        <FieldGrid>
          <Field label="שם" value={name} />
          <Field label="תפקיד" value={roleLabel} />
        </FieldGrid>
      </Card>

      <FormCard
        title="עריכת פרופיל"
        description="שדה ריק נשאר כפי שהוא. השינוי נרשם ביומן הפעולות."
        action={saveOwnProfile}
      >
        <HiddenField name="back" value={back} />
        <TextField name="full_name" label="שם מלא" defaultValue={name} />
        <TextField name="phone" label="טלפון (ריק = ללא שינוי)" />
        <Note>אימייל הכניסה אינו נערך כאן — הוא מתחלף רק דרך המשרד או ההנהלה.</Note>
        <SubmitButton label="שמירת הפרופיל" />
      </FormCard>

      <FormCard
        title="שינוי סיסמה"
        description="קישור לבחירת סיסמה חדשה נשלח לכתובת הדוא״ל שברשומה, והסיסמה נבחרת שם."
        action={sendOwnPasswordReset}
      >
        <HiddenField name="back" value={back} />
        <SubmitButton label="שליחת הקישור" />
      </FormCard>
    </>
  );
}
