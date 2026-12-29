// Every reason the guard, the connectors, the sync and the API can answer with has text in both
// languages. The codes are read from their sources, so a new one fails here until it is worded.
import { expect, test } from 'bun:test';
import { LANGUAGES } from '../i18n';

const packages = new URL('../../../../packages/', import.meta.url);
const read = (path: string) => Bun.file(new URL(path, packages)).text();
const found = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((m) => m[1] ?? '');
/** The quoted words of the first `export type <name> = | 'a' | 'b';`. */
const union = (text: string, name: string) =>
  found(new RegExp(`type ${name} =([^;]+);`).exec(text)?.[1] ?? '', /'(\w+)'/g);

test('every reason code has text', async () => {
  const connectorErrors = await read('connectors/src/errors.ts');
  const core = await Promise.all(
    [
      'data-sources/index.ts',
      'data-sources/deps.ts',
      'schema-sync/index.ts',
      'query-execution/index.ts',
    ].map((path) => read(`core/src/${path}`)),
  );
  const codes = new Set([
    ...union(await read('connectors/src/guard/types.ts'), 'RefusalCode'),
    ...found(
      /MESSAGES = \{([\s\S]+?)\} as const/.exec(connectorErrors)?.[1] ?? '',
      /^ {2}(\w+):/gm,
    ),
    ...core.flatMap((text) => [
      ...found(text, /(?:code|errorCode)(?: =|:) '([a-z_]+)'/g),
      ...found(text, /fail\('([a-z_]+)'/g),
    ]),
  ]);
  const refusals = new Set(
    core.flatMap((text) => found(text, /new AppError\(\s*\d+,\s*'([A-Z_]+)'/g)),
  );
  // Guards against a pattern that silently stops matching.
  for (const code of ['table_not_allowed', 'auth_failed', 'abandoned', 'busy', 'internal']) {
    expect(codes).toContain(code);
  }
  expect(refusals).toContain('SYNC_IN_PROGRESS');

  const kinds = union(await read('connectors/src/types.ts'), 'WritePrivilegeKind');
  expect(kinds).toContain('table_grant');

  for (const messages of Object.values(LANGUAGES)) {
    const { reasons, result } = messages.dataSources;
    expect([...codes].filter((code) => !(code in reasons))).toEqual([]);
    expect(kinds.filter((kind) => !(kind in result.privilege))).toEqual([]);
    expect([...refusals].filter((code) => !(code in messages.errors))).toEqual([]);
  }
});
