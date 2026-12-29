import { describe, expect, test } from 'bun:test';
import { AppError, createLogger } from '@datapilot/core';
import { t } from 'elysia';
import { createApp } from '../src/app.ts';

const lines: string[] = [];
const app = createApp({
  logger: createLogger({ write: (line) => lines.push(line) }),
  checkDatabase: async () => {},
  checkRedis: async () => {},
})
  .get('/boom', () => {
    throw new Error('driver said postgres://app:hunter2@db/shop');
  })
  .get('/forbidden', () => {
    throw new AppError(403, 'FORBIDDEN', 'You cannot do this');
  })
  .post('/echo', ({ body }) => body, { body: t.Object({ name: t.String() }) });

const call = (path: string, init?: RequestInit) =>
  app.handle(new Request(`http://api${path}`, init));
const post = (body: string) =>
  call('/echo', { method: 'POST', headers: { 'content-type': 'application/json' }, body });

describe('error format', () => {
  test.each([
    ['unknown route', () => call('/nope'), 404, 'NOT_FOUND'],
    ['invalid body', () => post('{"name": 1}'), 422, 'VALIDATION'],
    ['unreadable body', () => post('{'), 400, 'BAD_REQUEST'],
    ['domain error', () => call('/forbidden'), 403, 'FORBIDDEN'],
    ['unexpected error', () => call('/boom'), 500, 'INTERNAL'],
  ])('%s', async (_, send, status, code) => {
    const response = await send();
    expect(response.status).toBe(status);
    expect(response.headers.get('x-request-id')).toBeString();
    expect(await response.json()).toEqual({ error: { code, message: expect.any(String) } });
  });

  test('logs an unexpected error with its request id and without the credential', async () => {
    const response = await call('/boom', { headers: { 'x-request-id': 'req-77' } });
    expect(response.headers.get('x-request-id')).toBe('req-77');
    expect(await response.text()).not.toContain('hunter2');
    const logged = lines.join('\n');
    expect(logged).toContain('req-77');
    expect(logged).not.toContain('hunter2');
  });

  test('replaces an unsafe request id', async () => {
    const response = await call('/health', { headers: { 'x-request-id': 'a b"c' } });
    expect(response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });
});
