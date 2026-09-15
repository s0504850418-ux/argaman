import { expect, inject, it } from 'vitest';

// Passes on purpose. Run only by tests/integration/harness-exit-code.test.ts.
it('passes, on the embedded server', () => {
  expect(inject('databaseProvisioning')).toBe('embedded');
});
