import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test';
import { MODEL_PROVIDERS, type ModelProvider } from '@datapilot/contracts';
import { chat, EventType, type StreamChunk, toolDefinition } from '@tanstack/ai';
import { z } from 'zod';
import { createModelAdapter } from '../src/index.ts';
import { stubProvider } from './stubs.ts';

const KEY = 'sk-test-SECRET-0123456789';

const lookup = toolDefinition({
  name: 'lookup',
  description: 'Looks a thing up',
  inputSchema: z.object({ id: z.number() }),
});

/** Where each API expects the key. */
const KEY_HEADER: Record<ModelProvider, [string, string]> = {
  anthropic: ['x-api-key', KEY],
  openai: ['authorization', `Bearer ${KEY}`],
  gemini: ['x-goog-api-key', KEY],
  openrouter: ['authorization', `Bearer ${KEY}`],
  ollama: ['authorization', `Bearer ${KEY}`],
};

// What a key or an address in the environment would look like, to prove none is read.
const DECOYS = {
  ANTHROPIC_API_KEY: 'from-environment',
  ANTHROPIC_AUTH_TOKEN: 'from-environment',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:1',
  OPENAI_API_KEY: 'from-environment',
  OPENAI_BASE_URL: 'http://127.0.0.1:1',
  OPENAI_ORG_ID: 'from-environment',
  GOOGLE_API_KEY: 'from-environment',
  GEMINI_API_KEY: 'from-environment',
  GOOGLE_GENAI_USE_VERTEXAI: 'true',
  OPENROUTER_API_KEY: 'from-environment',
  OLLAMA_API_KEY: 'from-environment',
  OLLAMA_HOST: 'http://127.0.0.1:1',
};
const before = { ...process.env };
beforeAll(() => Object.assign(process.env, DECOYS));
afterAll(() => {
  for (const name of Object.keys(DECOYS)) {
    if (before[name] === undefined) delete process.env[name];
    else process.env[name] = before[name];
  }
});

describe.each([...MODEL_PROVIDERS])('%s adapter', (provider) => {
  let stub: ReturnType<typeof stubProvider>;
  beforeAll(() => {
    stub = stubProvider(provider);
  });
  afterAll(() => stub.stop());

  const adapter = (baseUrl = stub.url) =>
    createModelAdapter({ provider, model: 'some-model', apiKey: KEY, baseUrl });

  async function run(of = adapter(), abort = new AbortController()) {
    const events: StreamChunk[] = [];
    const logged: unknown[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
      spyOn(console, name).mockImplementation((...line) => {
        logged.push(line);
      }),
    );
    try {
      const stream = chat({
        adapter: of,
        threadId: 'thread',
        messages: [{ role: 'user', content: 'Hi' }],
        tools: [lookup],
        abortController: abort,
      });
      for await (const event of stream) {
        events.push(event);
      }
    } catch (error) {
      events.push({
        type: EventType.RUN_ERROR,
        code: (error as { code?: string }).code,
        message: String(error),
      } as StreamChunk);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
    // Nothing that left the adapter or reached a log holds the key.
    expect(JSON.stringify(events)).not.toContain(KEY);
    expect(Bun.inspect(logged)).not.toContain(KEY);
    return events;
  }

  const failure = (events: StreamChunk[]) =>
    (events.find((event) => event.type === EventType.RUN_ERROR) as { code?: string } | undefined)
      ?.code;

  const text = (events: StreamChunk[]) =>
    events
      .map((event) => (event.type === EventType.TEXT_MESSAGE_CONTENT ? event.delta : ''))
      .join('');

  test('streams text and reports usage, with the key it was given', async () => {
    stub.play({ kind: 'text' });
    const events = await run();
    expect(failure(events)).toBeUndefined();
    expect(text(events)).toBe('Hello');
    const finished = events.find((event) => event.type === EventType.RUN_FINISHED);
    expect(finished).toBeDefined();
    expect(JSON.stringify(finished)).toContain('11');
    expect(stub.hits).toHaveLength(1);
    const [name, value] = KEY_HEADER[provider];
    expect(stub.hits[0]?.headers.get(name)).toBe(value);
    expect(JSON.stringify([...(stub.hits[0]?.headers ?? [])])).not.toContain('from-environment');
  });

  test('passes on a tool call with its arguments', async () => {
    stub.play({ kind: 'tool' });
    const events = await run();
    expect(failure(events)).toBeUndefined();
    const start = events.find((event) => event.type === EventType.TOOL_CALL_START);
    expect(start).toMatchObject({ toolCallName: 'lookup' });
    const args = events
      .map((event) => (event.type === EventType.TOOL_CALL_ARGS ? event.delta : ''))
      .join('');
    expect(JSON.parse(args)).toEqual({ id: 1 });
  });

  test('abort stops the stream', async () => {
    stub.play({ kind: 'text', hang: true });
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 200);
    const events = await run(adapter(), abort);
    clearTimeout(timer);
    expect(text(events)).not.toContain('HelloHello');
    expect(events.some((event) => event.type === EventType.RUN_FINISHED)).toBe(false);
    expect([undefined, 'aborted']).toContain(failure(events));
  });

  test.each([
    [401, 'auth_failed'],
    [403, 'auth_failed'],
    [404, 'model_not_found'],
    [400, 'bad_request'],
    [429, 'rate_limited'],
    [500, 'provider_error'],
    [503, 'overloaded'],
    [529, 'overloaded'],
    [504, 'timeout'],
  ])('HTTP %i is %s, asked once', async (status, code) => {
    // A provider that quotes the key back in its error.
    stub.play({ kind: 'status', status, message: `bad key ${KEY}` });
    const events = await run();
    expect(failure(events)).toBe(code);
    expect(stub.hits).toHaveLength(1);
  });

  test('a structured output fails with the same clean codes', async () => {
    stub.play({ kind: 'status', status: 401, message: `bad key ${KEY}` });
    const request = {
      chatOptions: {
        model: 'some-model',
        messages: [{ role: 'user' as const, content: 'Hi' }],
      } as never,
      outputSchema: { type: 'object' as const, properties: {} },
    };
    const error = await adapter()
      .structuredOutput(request)
      .catch((failed: unknown) => failed);
    expect(error).toMatchObject({ name: 'ModelError', code: 'auth_failed' });
    expect(Bun.inspect(error)).not.toContain(KEY);
  });

  test('a server that cannot be reached is unreachable', async () => {
    expect(failure(await run(adapter('http://127.0.0.1:1')))).toBe('unreachable');
  });

  test('an answer that cannot be read is a failure', async () => {
    stub.play({ kind: 'garbage' });
    expect(failure(await run())).toBeString();
  });
});

const refusals: ModelProvider[] = ['anthropic', 'openai', 'gemini', 'openrouter'];
describe.each(refusals)('%s refusal and overflow', (provider) => {
  let stub: ReturnType<typeof stubProvider>;
  beforeAll(() => {
    stub = stubProvider(provider);
  });
  afterAll(() => stub.stop());

  async function code() {
    const events: StreamChunk[] = [];
    const adapter = createModelAdapter({
      provider,
      model: 'some-model',
      apiKey: KEY,
      baseUrl: stub.url,
    });
    for await (const event of chat({
      adapter,
      threadId: 'thread',
      messages: [{ role: 'user', content: 'Hi' }],
    })) {
      events.push(event);
    }
    const found = events.find((event) => event.type === EventType.RUN_ERROR);
    return (found as { code?: string } | undefined)?.code;
  }

  test('a refusal is refused', async () => {
    stub.play({ kind: 'refusal' });
    expect(await code()).toBe('refused');
  });

  test('a conversation that is too long is context_too_long', async () => {
    const overflow = {
      anthropic: { type: 'invalid_request_error', message: 'prompt is too long: 9 > 8' },
      openai: { type: 'context_length_exceeded', message: 'too long' },
      gemini: {
        type: 'INVALID_ARGUMENT',
        message: 'The input token count (9) exceeds the maximum number of tokens allowed (8).',
      },
      openrouter: {
        message: "This endpoint's maximum context length is 8 tokens. Please reduce the length.",
      },
      ollama: {},
    }[provider];
    stub.play({ kind: 'status', status: 400, ...overflow });
    expect(await code()).toBe('context_too_long');
  });
});
