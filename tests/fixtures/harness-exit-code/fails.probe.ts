import { expect, inject, it } from 'vitest';

// Fails on purpose. Run only by tests/integration/harness-exit-code.test.ts.
it('fails, on the embedded server, so the exit code has something to carry', () => {
  expect(inject('databaseProvisioning')).toBe('embedded');
  expect('this probe').toBe('a failure');
});
