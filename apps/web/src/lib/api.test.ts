import { afterEach, expect, test } from 'bun:test';
import { call, client } from './api';

const real = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = real;
});

test('text that looks like a date stays text: a name, or a value of a query result', async () => {
  const sent = [{ id: '1', name: '2024-03-01', createdAt: '2026-12-29T03:00:00.000Z' }];
  globalThis.fetch = (async () => Response.json(sent)) as unknown as typeof fetch;
  const got: unknown = await call(client.api.organizations.get());
  expect(got).toEqual(sent);
});
