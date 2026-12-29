import { describe, expect, test } from 'bun:test';
import { EnvError, parseEnv } from '../src/env.ts';

const production = {
  NODE_ENV: 'production',
  DATABASE_URL: 'postgres://datapilot:s3cr3t-Kq9@db:5432/datapilot',
  REDIS_URL: 'redis://redis:6379',
  BETTER_AUTH_SECRET: 'q8Zr2Lw6Tn4Vb0Xc7Hj1Df5Gk9Ms3Pa8',
  ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
};

describe('env validation', () => {
  test('accepts a complete production environment', () => {
    expect(parseEnv(production).API_PORT).toBe(3000);
  });

  test.each(['BETTER_AUTH_SECRET', 'ENCRYPTION_KEY', 'DATABASE_URL'])(
    'refuses production start with %s missing',
    (name) => {
      expect(() => parseEnv({ ...production, [name]: undefined })).toThrow(name);
      expect(() => parseEnv({ ...production, [name]: '' })).toThrow(EnvError);
    },
  );

  test.each([
    ['BETTER_AUTH_SECRET', 'change-me-change-me-change-me-change-me'],
    ['ENCRYPTION_KEY', Buffer.from('change-me-change-me-change-me-00').toString('base64')],
    ['DATABASE_URL', 'postgres://datapilot:datapilot-dev-only@db:5432/datapilot'],
    ['DATABASE_URL', 'postgres://datapilot@db:5432/datapilot'],
  ])('refuses production start with a placeholder or empty %s', (name, value) => {
    expect(() => parseEnv({ ...production, [name]: value })).toThrow(name);
  });

  test('refuses production start with the values of .env.example', async () => {
    const text = await Bun.file(new URL('../../../.env.example', import.meta.url)).text();
    const example = Object.fromEntries(
      text
        .split('\n')
        .filter((line) => /^[A-Z_]+=/.test(line))
        .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
    );
    expect(() => parseEnv({ ...example, NODE_ENV: 'development' })).not.toThrow();
    expect(() => parseEnv({ ...example, NODE_ENV: 'production' })).toThrow('placeholder');
  });

  test('never repeats a secret value in the error', () => {
    const secret = 'short-but-private';
    expect(() => parseEnv({ ...production, BETTER_AUTH_SECRET: secret })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining(secret) }),
    );
  });
});
