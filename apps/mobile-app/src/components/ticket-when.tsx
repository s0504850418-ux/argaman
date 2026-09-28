import { StyleSheet, View } from 'react-native';

import { TICKET_WHEN_EXPLANATION, TICKET_WHEN_OPTIONS } from '@argaman/client-core';
import type { TicketWhen } from '@argaman/client-core';
import { Chip, Note, SectionTitle } from '@argaman/mobile-core';

/**
 * "מתי" on every phone form that opens a ticket (owner instruction, round 2a
 * item 2, 2026-09-29): "בביקור הקרוב" — the default, a regular ticket that
 * joins the site's next visit — or "היום — קריאת חירום", which opens no
 * ticket: the form goes on to the emergency call screen with what was typed,
 * where the fee and the arrival commitment are shown before sending. The
 * web's `TicketWhenField`.
 */
export function TicketWhenPicker({
  value,
  onChange,
  disabled = false,
}: {
  value: TicketWhen;
  onChange: (next: TicketWhen) => void;
  disabled?: boolean;
}) {
  return (
    <>
      <SectionTitle>מתי</SectionTitle>
      <View style={styles.choices}>
        {TICKET_WHEN_OPTIONS.map((option) => (
          <Chip
            key={option.value}
            label={option.label}
            active={value === option.value}
            onPress={() => onChange(option.value)}
            disabled={disabled}
          />
        ))}
      </View>
      <Note>{TICKET_WHEN_EXPLANATION}</Note>
    </>
  );
}

const styles = StyleSheet.create({
  choices: { flexDirection: 'row-reverse', flexWrap: 'wrap', gap: 8 },
});
