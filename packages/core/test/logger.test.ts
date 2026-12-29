import { describe, expect, test } from 'bun:test';
import { createLogger, type LogFields } from '../src/logger.ts';

function log(fields: LogFields, message = 'event') {
  const lines: string[] = [];
  createLogger({ write: (line) => lines.push(line) }).info(message, fields);
  return lines.join('\n');
}

describe('logger', () => {
  test('redacts password, token, apiKey, authorization and cookie, nested ones too', () => {
    const line = log({
      password: 'leak-1',
      token: 'leak-2',
      apiKey: 'leak-3',
      authorization: 'leak-4',
      cookie: 'leak-5',
      request: {
        headers: new Headers({ Authorization: 'leak-6', Cookie: 'leak-7', 'x-api-key': 'leak-8' }),
        attempts: [{ Password: 'leak-9', access_token: 'leak-10', client_secret: 'leak-11' }],
        'set-cookie': ['leak-12'],
      },
    });
    expect(line).not.toContain('leak-');
    expect(line).toContain('[redacted]');
  });

  test('keeps fields that are not secrets', () => {
    expect(JSON.parse(log({ inputTokens: 42, user: { id: 'u1' } }))).toMatchObject({
      msg: 'event',
      inputTokens: 42,
      user: { id: 'u1' },
    });
  });

  test('hides credentials inside URLs, in messages and error text', () => {
    const line = log(
      { error: new Error('cannot reach postgres://app:leak-1@db:5432/shop') },
      'redis://:leak-2@redis:6379 refused',
    );
    expect(line).not.toContain('leak-');
    expect(line).toContain('db:5432/shop');
  });

  test('survives circular values', () => {
    const loop: LogFields = {};
    loop.self = loop;
    expect(log({ loop })).toContain('[circular]');
  });

  test('passes child fields on and redacts them', () => {
    const lines: string[] = [];
    createLogger({ write: (line) => lines.push(line) })
      .child({ requestId: 'r1', token: 'leak-1' })
      .warn('slow');
    expect(JSON.parse(lines[0] ?? '')).toMatchObject({ requestId: 'r1', token: '[redacted]' });
  });
});

test('a failed statement is logged without the values it carried', () => {
  const lines: string[] = [];
  const cause = Object.assign(new Error('duplicate key value violates unique constraint "u"'), {
    code: '23505',
    detail: 'Key (email)=(ada@example.com) already exists.',
  });
  const query = 'insert into "query_results" ("rows") values ($1)';
  const rows = '[["Somchai\\n    at 1 Main Street"]]\n    at Somchai (x.ts:1:1)';
  const error = Object.assign(new Error(`Failed query: ${query}\nparams: ${rows}`, { cause }), {
    query,
    params: [rows],
  });
  createLogger({ write: (line) => lines.push(line) }).error('request failed', { error });
  const line = lines.join('');
  expect(line).not.toContain('Somchai');
  expect(line).not.toContain('ada@example.com');
  expect(line).toContain('query_results');
  expect(line).toContain('23505');
  expect(line).toContain('logger.test.ts');
});
