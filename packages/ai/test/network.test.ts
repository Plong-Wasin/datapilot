import { afterAll, describe, expect, test } from 'bun:test';
import type { NetworkPolicy } from '@datapilot/connectors';
import { chat, EventType } from '@tanstack/ai';
import { createModelAdapter } from '../src/index.ts';
import { stubProvider } from './stubs.ts';

const stub = stubProvider('ollama');
const redirect = Bun.serve({
  port: 0,
  hostname: '127.0.0.1',
  fetch: () => Response.redirect(`${stub.url}/api/chat`, 307),
});
afterAll(() => {
  stub.stop();
  redirect.stop(true);
});

async function ask(baseUrl: string, network: NetworkPolicy) {
  stub.play({ kind: 'text' });
  const adapter = createModelAdapter({ provider: 'ollama', model: 'm', baseUrl, network });
  let error: string | undefined;
  for await (const event of chat({
    adapter,
    threadId: 'thread',
    messages: [{ role: 'user', content: 'Hi' }],
  })) {
    if (event.type === EventType.RUN_ERROR) error = (event as { code?: string }).code;
  }
  return error;
}

describe('an Ollama-compatible server address', () => {
  const port = new URL(stub.url).port;
  const resolvesTo = (address: string) => async () => [{ address }];

  test('a private address is refused unless the operator allows it', async () => {
    for (const url of [stub.url, 'http://10.0.0.5:11434', 'http://169.254.169.254']) {
      expect(await ask(url, {})).toBe('address_refused');
    }
    expect(await ask(`http://ollama.test:${port}`, { lookup: resolvesTo('127.0.0.1') })).toBe(
      'address_refused',
    );
    expect(stub.hits).toHaveLength(0);

    expect(await ask(stub.url, { allow: ['127.0.0.1/32'] })).toBeUndefined();
    expect(stub.hits).toHaveLength(1);
  });

  test('the checked address is dialled, under the name asked for', async () => {
    let lookups = 0;
    const network = {
      allow: ['127.0.0.1/32'],
      // The name does not exist: only the address that was checked can have been dialled.
      lookup: async () => {
        lookups++;
        return [{ address: '127.0.0.1' }];
      },
    };
    expect(await ask(`http://ollama.invalid:${port}`, network)).toBeUndefined();
    expect(stub.hits[0]?.headers.get('host')).toBe(`ollama.invalid:${port}`);
    expect(lookups).toBe(1);
  });

  test('a redirect is not followed', async () => {
    const url = `http://127.0.0.1:${redirect.port}`;
    expect(await ask(url, { allow: ['127.0.0.1/32'] })).toBe('unreachable');
    expect(stub.hits).toHaveLength(0);
  });
});
