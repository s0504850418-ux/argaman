import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * The run asks before it issues (finding 14, owner approval 2026-10-01):
 * both surfaces read GET /billing/preview — the run itself, rolled back —
 * put its numbers and its month in front of the person with "הפעולה לא
 * ניתנת לביטול כאן", and say "אין חיובים להנפקה" instead of running for
 * nothing. The equality of the dialog's numbers with the run's result, and
 * that a preview writes nothing, are integration facts
 * (billing-proration.test.ts); here the screens are held to the flow. The
 * automatic monthly run never passes through these screens.
 */

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const read = (rel: string) => readFileSync(join(repoRoot, rel), 'utf8');

describe('the billing run confirms first', () => {
  it('the phone previews, confirms in a dialog, and knows an empty run', () => {
    const source = read('apps/mobile-app/app/staff/finance/index.tsx');
    expect(source).toContain('previewBilling');
    expect(source).toContain('<ConfirmDialog');
    expect(source).toContain('אין חיובים להנפקה');
    expect(source).toContain('הפעולה לא ניתנת לביטול כאן');
  });

  it('the web previews, confirms on its own card, and knows an empty run', () => {
    const source = read('apps/admin-web/src/app/(app)/finance/page.tsx');
    expect(source).toContain('previewBilling');
    expect(source).toContain('אישור והנפקה');
    expect(source).toContain('אין חיובים להנפקה');
    expect(source).toContain('הפעולה לא ניתנת לביטול כאן');
  });
});
