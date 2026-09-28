import { useState } from 'react';
import { useRouter } from 'expo-router';
import { ScrollView, StyleSheet } from 'react-native';

import { createQuote } from '@argaman/api-client';
import { Chip, Field, NumberField, normaliseAmount, useSession } from '@argaman/mobile-core';
import { QUOTE_SOURCES } from '@argaman/shared-types';
import type { QuoteSource } from '@argaman/shared-types';

import { FilterRow, FormCard, OwnerOnly, Picker } from '@/components/staff-ui';
import { QUOTE_SOURCE_LABELS } from '@/lib/quote-labels';
import { siteLabel, useAction, useSites } from '@/lib/staff';

import { palette } from '@argaman/design-tokens';
/**
 * Opening a quote against a site.
 *
 * A price that is not on the price list needs management approval before the
 * outcome can be recorded. The price is a decimal string submitted exactly as
 * typed; nothing here parses it. A quote against a lead is opened from the
 * CRM on the web, which is where leads live.
 */
export default function NewQuoteScreen() {
  return (
    <OwnerOnly>
      <NewQuoteForm />
    </OwnerOnly>
  );
}

function NewQuoteForm() {
  const { api } = useSession();
  const router = useRouter();
  const sites = useSites(api);
  const action = useAction();

  const [siteId, setSiteId] = useState<string | null>(null);
  const [source, setSource] = useState<QuoteSource>('technician_identified');
  const [description, setDescription] = useState('');
  const [isStandard, setIsStandard] = useState(true);
  const [agreedPrice, setAgreedPrice] = useState('');

  const submit = () => {
    if (siteId === null) return;
    action.run(async () => {
      const quote = await createQuote(api, {
        site_id: siteId,
        source,
        description: description.trim(),
        // Unchecked means a price that is not on the price list, which is what
        // makes management approval a precondition for closing it.
        is_standard: isStandard,
        agreed_price: agreedPrice.trim() === '' ? null : normaliseAmount(agreedPrice),
      });
      router.replace(`/staff/quotes/${quote.id}`);
    }, 'הצעת המחיר נרשמה.');
  };

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <FormCard
        title="הצעה חדשה"
        description="מחיר מיוחד — כלומר שאינו לפי המחירון — יידרש לאישור הנהלה לפני שאפשר יהיה לרשום את תוצאתו."
        action={action}
        submitLabel="פתיחת הצעה"
        onSubmit={submit}
        disabled={siteId === null || description.trim() === ''}
      >
        <Picker
          label="סניף"
          options={(sites.data ?? []).map((site) => ({ value: site.id, label: siteLabel(site) }))}
          value={siteId}
          onChange={setSiteId}
          disabled={action.busy}
        />
        <FilterRow>
          {QUOTE_SOURCES.map((value) => (
            <Chip
              key={value}
              label={QUOTE_SOURCE_LABELS[value]}
              active={source === value}
              disabled={action.busy}
              onPress={() => setSource(value)}
            />
          ))}
        </FilterRow>
        <Field
          label="תיאור העבודה"
          value={description}
          onChangeText={setDescription}
          multiline
          editable={!action.busy}
        />
        <FilterRow>
          <Chip
            label="מחיר לפי מחירון"
            active={isStandard}
            disabled={action.busy}
            onPress={() => setIsStandard(true)}
          />
          <Chip
            label="מחיר מיוחד"
            active={!isStandard}
            disabled={action.busy}
            onPress={() => setIsStandard(false)}
          />
        </FilterRow>
        <NumberField
          label="הסכום שסוכם (מספר עשרוני בשקלים, למשל 1450.00; אפשר להשאיר ריק)"
          kind="decimal"
          value={agreedPrice}
          onChangeText={setAgreedPrice}
          editable={!action.busy}
        />
      </FormCard>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 10, backgroundColor: palette.base, paddingBottom: 32 },
});
