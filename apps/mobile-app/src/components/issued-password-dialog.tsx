import { StyleSheet, Text } from 'react-native';

import { ConfirmDialog } from '@argaman/mobile-core';

import { fieldProfile, nativeFonts, palette, radii } from '@argaman/design-tokens';

const T = fieldProfile.text;

/**
 * The one-time display of a server-generated initial password
 * (DECISIONS.md §8): the app's own window — never Alert.alert — with the
 * credential selectable and the warning that it will not be shown again.
 * Both buttons close it, because there is nothing else to do with it; a
 * password lost anyway is recovered with another "איפוס עם סיסמה ראשונית".
 *
 * Shared by the staff list's reset flow and the add-employee screen
 * (round 2c item 7 split them into two files); the dialog itself is the
 * one it always was.
 */
export function IssuedPasswordDialog({
  issued,
  onClose,
}: {
  issued: { title: string; username: string | null; password: string } | null;
  onClose: () => void;
}) {
  return (
    <ConfirmDialog
      visible={issued !== null}
      title={issued?.title ?? 'סיסמה ראשונית'}
      message="הסיסמה מוצגת פעם אחת בלבד — לא יוצג שוב. העבירו אותה לעובד עכשיו; בכניסה הראשונה המערכת תחייב אותו לבחור סיסמה חדשה."
      confirmLabel="העברתי את הסיסמה לעובד"
      cancelLabel="סגירה"
      onConfirm={onClose}
      onCancel={onClose}
    >
      {issued === null ? null : (
        <>
          {issued.username === null ? null : (
            <>
              <Text style={styles.credentialLabel}>שם משתמש</Text>
              <Text style={styles.credential} selectable>
                {issued.username}
              </Text>
            </>
          )}
          <Text style={styles.credentialLabel}>סיסמה ראשונית</Text>
          <Text style={styles.credential} selectable>
            {issued.password}
          </Text>
        </>
      )}
    </ConfirmDialog>
  );
}

const styles = StyleSheet.create({
  credentialLabel: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
  credential: {
    fontSize: T.cardTitle,
    fontFamily: nativeFonts.heading.bold,
    color: palette.ink,
    textAlign: 'center',
    writingDirection: 'ltr',
    backgroundColor: palette.base,
    borderRadius: radii.md,
    paddingVertical: 8,
    paddingHorizontal: 12,
    letterSpacing: 1,
  },
});
