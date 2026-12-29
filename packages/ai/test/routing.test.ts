import { afterAll, describe, expect, test } from 'bun:test';
import { chat, EventType, type StreamChunk } from '@tanstack/ai';
import { createModelAdapter, createRoutedAdapter, ModelError } from '../src/index.ts';
import { createFakeAdapter, type FakeTurn } from '../testing/index.ts';
import { stubProvider } from './stubs.ts';

const candidate = (model: string, turns: FakeTurn[]) => {
  const fake = createFakeAdapter(turns, {});
  return {
    fake,
    entry: { provider: 'anthropic' as const, model, adapter: () => fake.adapter },
  };
};

async function ask(adapter: Parameters<typeof chat>[0]['adapter'], abort = new AbortController()) {
  const events: StreamChunk[] = [];
  const stream = chat({
    adapter,
    threadId: 'thread',
    messages: [{ role: 'user', content: 'Hi' }],
    abortController: abort,
  });
  for await (const event of stream as AsyncIterable<StreamChunk>) events.push(event);
  return {
    text: events
      .map((event) => (event.type === EventType.TEXT_MESSAGE_CONTENT ? event.delta : ''))
      .join(''),
    error: (events.find((event) => event.type === EventType.RUN_ERROR) as { code?: string })?.code,
    started: events.filter((event) => event.type === EventType.RUN_STARTED).length,
  };
}

describe('fallback', () => {
  test('an overload before the first token moves on to the next model', async () => {
    const first = candidate('first', [{ steps: [{ fail: 'overloaded' }] }]);
    const second = candidate('second', [{ steps: [{ text: 'from the second' }] }]);
    const failures: string[] = [];
    const routed = createRoutedAdapter([first.entry, second.entry], {
      onFailure: ({ model, code }) => failures.push(`${model}:${code}`),
    });
    expect(await ask(routed.adapter)).toEqual({
      text: 'from the second',
      error: undefined,
      started: 1,
    });
    expect(failures).toEqual(['first:overloaded']);
    expect(routed.used()).toEqual({ provider: 'anthropic', model: 'second' });
  });

  test.each(['rate_limited', 'timeout', 'provider_error'] as const)('%s moves on', async (code) => {
    const first = candidate('first', [{ steps: [{ fail: code }] }]);
    const second = candidate('second', [{ steps: [{ text: 'ok' }] }]);
    const routed = createRoutedAdapter([first.entry, second.entry]);
    expect((await ask(routed.adapter)).text).toBe('ok');
  });

  test('an overload after the first token does not', async () => {
    const first = candidate('first', [{ steps: [{ text: 'half' }, { fail: 'overloaded' }] }]);
    const second = candidate('second', [{ steps: [{ text: 'never' }] }]);
    const routed = createRoutedAdapter([first.entry, second.entry]);
    expect(await ask(routed.adapter)).toMatchObject({ text: 'half', error: 'overloaded' });
    expect(second.fake.calls).toHaveLength(0);
  });

  test('once a model answered, a later call of the run stays with it', async () => {
    const first = candidate('first', [
      { steps: [{ text: 'one' }] },
      { steps: [{ fail: 'overloaded' }] },
    ]);
    const second = candidate('second', [{ steps: [{ text: 'never' }] }]);
    const routed = createRoutedAdapter([first.entry, second.entry]);
    await ask(routed.adapter);
    expect((await ask(routed.adapter)).error).toBe('overloaded');
    expect(second.fake.calls).toHaveLength(0);
  });

  test.each(['bad_request', 'refused', 'auth_failed', 'context_too_long'] as const)(
    '%s does not move on',
    async (code) => {
      const first = candidate('first', [{ steps: [{ fail: code }] }]);
      const second = candidate('second', [{ steps: [{ text: 'never' }] }]);
      const routed = createRoutedAdapter([first.entry, second.entry]);
      expect((await ask(routed.adapter)).error).toBe(code);
      expect(second.fake.calls).toHaveLength(0);
    },
  );

  test('a model that sends nothing in time is a timeout, and the next one answers', async () => {
    const first = candidate('first', [{ steps: [{ delayMs: 5000 }, { text: 'late' }] }]);
    const second = candidate('second', [{ steps: [{ text: 'in time' }] }]);
    const routed = createRoutedAdapter([first.entry, second.entry], { firstTokenTimeoutMs: 50 });
    expect((await ask(routed.adapter)).text).toBe('in time');
  });

  test('a provider that cannot be reached moves on, a refused address does not', async () => {
    const down = candidate('first', [{ steps: [{ fail: 'unreachable' }] }]);
    const next = candidate('second', [{ steps: [{ text: 'here' }] }]);
    expect((await ask(createRoutedAdapter([down.entry, next.entry]).adapter)).text).toBe('here');

    const refused = candidate('first', [{ steps: [{ fail: 'address_refused' }] }]);
    const unused = candidate('second', []);
    const routed = createRoutedAdapter([refused.entry, unused.entry]);
    expect((await ask(routed.adapter)).error).toBe('address_refused');
  });

  test('the last model reports its failure', async () => {
    const first = candidate('first', [{ steps: [{ fail: 'overloaded' }] }]);
    const second = candidate('second', [{ steps: [{ fail: 'rate_limited' }] }]);
    const routed = createRoutedAdapter([first.entry, second.entry]);
    expect((await ask(routed.adapter)).error).toBe('rate_limited');
    expect(routed.used()).toBeUndefined();
  });

  test('a cancelled run does not try the next model', async () => {
    const first = candidate('first', [{ steps: [{ delayMs: 5000 }] }]);
    const second = candidate('second', [{ steps: [{ text: 'never' }] }]);
    const routed = createRoutedAdapter([first.entry, second.entry]);
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 50);
    await ask(routed.adapter, abort);
    expect(second.fake.calls).toHaveLength(0);
  });

  test('structured output falls back on overload only', async () => {
    const request = { chatOptions: {} as never, outputSchema: {} };
    const overloaded = candidate('first', [{ steps: [{ fail: 'overloaded' }] }]);
    const next = candidate('second', [{ steps: [{ text: '{"a":1}' }] }]);
    const routed = createRoutedAdapter([overloaded.entry, next.entry]);
    expect((await routed.adapter.structuredOutput(request)).data).toEqual({ a: 1 });

    const bad = candidate('first', [{ steps: [{ fail: 'bad_request' }] }]);
    const unused = candidate('second', []);
    await expect(
      createRoutedAdapter([bad.entry, unused.entry]).adapter.structuredOutput(request),
    ).rejects.toEqual(new ModelError('bad_request'));
    expect(unused.fake.calls).toHaveLength(0);
  });
});

describe('fallback between real adapters', () => {
  const primary = stubProvider('anthropic');
  const secondary = stubProvider('openai');
  afterAll(() => {
    primary.stop();
    secondary.stop();
  });

  const routed = () =>
    createRoutedAdapter(
      (['anthropic', 'openai'] as const).map((provider) => ({
        provider,
        model: `${provider}-model`,
        adapter: () =>
          createModelAdapter({
            provider,
            model: `${provider}-model`,
            apiKey: 'key',
            baseUrl: (provider === 'anthropic' ? primary : secondary).url,
          }),
      })),
    ).adapter;

  test('HTTP 529 reaches the next provider, HTTP 400 does not', async () => {
    primary.play({ kind: 'status', status: 529, type: 'overloaded_error' });
    secondary.play({ kind: 'text' });
    expect((await ask(routed())).text).toBe('Hello');
    expect(secondary.hits[0]?.body.model).toBe('openai-model');

    primary.play({ kind: 'status', status: 400 });
    secondary.play({ kind: 'text' });
    expect((await ask(routed())).error).toBe('bad_request');
    expect(secondary.hits).toHaveLength(0);
  });
});
