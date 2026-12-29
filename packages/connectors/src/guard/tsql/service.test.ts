import { afterAll, describe, expect, test } from 'bun:test';
import { guard } from '../index.ts';
import { allowed, parser } from './fixtures.ts';

const servers: { stop(force?: boolean): unknown }[] = [];
afterAll(() => {
  for (const server of servers) server.stop(true);
});

/** A parser service that answers whatever the test decides. */
function fake(respond: () => Response | Promise<Response>): string {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: respond });
  servers.push(server);
  return server.url.href;
}

const check = (url: string, timeoutMs = 2000) =>
  guard('select 1', { dialect: 'tsql', tables: allowed, parser: { url, timeoutMs } });

type Json = Record<string, unknown>;
interface Query extends Json {
  SelectElements: { Expression: Json }[];
}
interface Answer {
  tree: { Batches: { Statements: { $type: string; QueryExpression: Query }[] }[] };
}

/** The service's real answer for `select 1`, to change one thing in. */
async function selectOne() {
  const response = await fetch(new URL('/parse', parser.url), { method: 'POST', body: 'select 1' });
  return (await response.json()) as Answer;
}

const statement = (answer: Answer) =>
  answer.tree.Batches[0]?.Statements[0] as Answer['tree']['Batches'][0]['Statements'][0];
const element = (answer: Answer) =>
  statement(answer).QueryExpression.SelectElements[0] as { Expression: Json };

describe('a tree the guard does not know is refused', () => {
  test('the unchanged answer is accepted', async () => {
    const answer = await selectOne();
    expect(await check(fake(() => Response.json(answer)))).toEqual({ ok: true, tables: [] });
  });

  test.each<[string, (answer: Answer) => void]>([
    ['MadeUpExpression', (a) => (element(a).Expression = { $type: 'MadeUpExpression' })],
    ['MadeUpStatementKind', (a) => (statement(a).$type = 'MadeUpStatementKind')],
    ['IntegerLiteral.MadeUpField', (a) => (element(a).Expression.MadeUpField = true)],
    [
      'QuerySpecification.MadeUpClause',
      (a) => {
        statement(a).QueryExpression.MadeUpClause = { $type: 'Anything' };
      },
    ],
  ])('%s', async (name, change) => {
    const answer = await selectOne();
    change(answer);
    const result = await check(fake(() => Response.json(answer)));
    expect(result).toMatchObject({ ok: false, code: 'unsupported' });
    expect(result.ok ? '' : result.message).toContain(name);
  });
});

describe('Q10: a parser service that is down or slow refuses the statement and says why', () => {
  const refused = async (url: string, reason: string, timeoutMs?: number) => {
    const result = await check(url, timeoutMs);
    expect(result).toMatchObject({ ok: false, code: 'parser_unavailable' });
    expect(result.ok ? '' : result.message).toContain(reason);
  };

  test('down', async () => {
    const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
    const url = server.url.href;
    server.stop(true);
    await refused(url, 'could not be reached');
  });

  test('slow, within its timeout', async () => {
    const url = fake(() => new Promise<Response>(() => {}));
    const start = performance.now();
    await refused(url, 'did not answer within 200 ms', 200);
    expect(performance.now() - start).toBeLessThan(1500);
  });

  test('failing', async () => {
    await refused(
      fake(() => new Response('no', { status: 500 })),
      'status 500',
    );
  });

  test('answering nonsense', async () => {
    await refused(
      fake(() => new Response('<html>')),
      'could not be reached',
    );
    await refused(
      fake(() => Response.json({})),
      'cannot be read',
    );
  });

  test('not configured', async () => {
    const result = await guard('select 1', { dialect: 'tsql', tables: allowed });
    expect(result).toMatchObject({ ok: false, code: 'dialect_unavailable' });
  });

  test('PostgreSQL does not need it', async () => {
    const result = await guard('select 1', { dialect: 'postgres', tables: allowed });
    expect(result).toMatchObject({ ok: true });
  });
});
