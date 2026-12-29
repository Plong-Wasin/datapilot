import { expect, test } from 'bun:test';
import { MODEL_PROVIDERS, providerConnectionInput } from '@datapilot/contracts';
import { classify } from '../src/index.ts';
import { createFakeAdapter } from '../testing/index.ts';

test('production refuses the fake adapter', () => {
  expect(() => createFakeAdapter([], { NODE_ENV: 'production' })).toThrow('production');
  // Nothing a connection or a model choice can name leads to it.
  expect(MODEL_PROVIDERS as readonly string[]).not.toContain('fake');
  expect(providerConnectionInput.safeParse({ name: 'x', provider: 'fake' }).success).toBe(false);
});

test('a failure nothing is known about is `failed`, without its text', () => {
  expect(classify(new Error('something with a secret'))).toBe('failed');
});
