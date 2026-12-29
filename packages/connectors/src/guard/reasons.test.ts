// What a screen needs to say a refusal in its reader's language: a stable key, and only data.
import { describe, expect, test } from 'bun:test';
import { guard } from './index.ts';

const tables = [{ schema: 'shop', name: 'orders', columns: ['id', 'total'] }];
const refusal = (sql: string) => guard(sql, { dialect: 'postgres', tables });

describe('the reason of a refusal', () => {
  test('is the code, with the name of what was refused as data', async () => {
    expect(await refusal('select token from shop.secrets')).toMatchObject({
      code: 'table_not_allowed',
      reason: 'table_not_allowed',
      name: 'shop.secrets',
    });
  });

  test('has a key of its own where one code covers several things, and no English data', async () => {
    for (const [sql, code, reason] of [
      ['-- only a comment', 'syntax', 'no_statement'],
      ['select 1\u0000', 'syntax', 'unsendable_characters'],
      ['select * from generate_series(1, 2) as g(a int)', 'unsupported', 'column_definitions'],
    ] as const) {
      const found = await refusal(sql);
      expect(found).toMatchObject({ code, reason });
      expect('name' in found).toBe(false);
    }
  });
});
