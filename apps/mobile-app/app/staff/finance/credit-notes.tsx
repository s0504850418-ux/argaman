import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet, Text } from 'react-native';

import { listCreditNotes } from '@argaman/api-client';
import {
  ListRow,
  PagedList,
  formatInstant,
  formatMoney,
  usePagedList,
  useSession,
} from '@argaman/mobile-core';

import { OwnerOnly } from '@/components/staff-ui';
import { PAGE_LIMIT } from '@/lib/staff';

import { fieldProfile, nativeFonts, palette } from '@argaman/design-tokens';

const T = fieldProfile.text;
/**
 * Every credit issued, newest first (round 2d part 3, item א) — including the
 * general ones tied to no charge, which until this screen appeared nowhere on
 * the phone. Read-only: issuing stays on the charge and site screens, where
 * the ceiling is in front of the eyes. A row with a charge opens that charge.
 */
export default function StaffCreditNotesScreen() {
  return (
    <OwnerOnly>
      <CreditNotesList />
    </OwnerOnly>
  );
}

function CreditNotesList() {
  const { api } = useSession();
  const router = useRouter();

  const state = usePagedList(
    (cursor) => listCreditNotes(api, { cursor, limit: PAGE_LIMIT }),
    [api],
  );

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Text style={styles.heading}>כל הזיכויים</Text>
      <Text style={styles.hint}>
        החדשים ראשונים, כולל זיכויים כלליים שאינם קשורים לחיוב. הנפקת זיכוי נעשית ממסך החיוב או
        מכספי הסניף.
      </Text>
      <PagedList state={state} empty="עוד לא הונפקו זיכויים." notLoaded="הזיכויים לא נטענו.">
        {(notes) => (
          <>
            {notes.map((note) => (
              <ListRow
                key={note.id}
                title={`${note.customer_name} · ${note.site_name}`}
                badge={note.related_charge_id === null ? 'זיכוי כללי' : 'כנגד חיוב'}
                line2={`${formatMoney(note.amount)} · ${note.reason}`}
                line3={`הונפק ${formatInstant(note.issued_at)}${
                  note.issued_by_name === null ? '' : ` · ${note.issued_by_name}`
                }`}
                contextLines={2}
                {...(note.related_charge_id === null
                  ? {}
                  : {
                      onPress: () => {
                        router.push(
                          `/staff/finance/sites/${note.site_id}/${note.related_charge_id ?? ''}`,
                        );
                      },
                    })}
              />
            ))}
          </>
        )}
      </PagedList>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
  heading: { fontSize: T.cardTitle, fontFamily: nativeFonts.heading.bold, textAlign: 'right' },
  hint: { fontSize: T.help, textAlign: 'right', opacity: 0.7 },
});
