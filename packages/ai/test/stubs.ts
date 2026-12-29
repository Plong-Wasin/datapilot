// Local HTTP stubs that speak each provider's streaming API. No test reaches a real provider.
import type { ModelProvider } from '@datapilot/contracts';

export type Script =
  | { kind: 'text'; hang?: boolean }
  | { kind: 'tool' }
  | { kind: 'status'; status: number; type?: string; message?: string }
  | { kind: 'refusal' }
  | { kind: 'garbage' };

export type Hit = { path: string; headers: Headers; body: Record<string, unknown> };

const sse = (events: [string | undefined, unknown][]) =>
  events.map(
    ([event, data]) =>
      `${event ? `event: ${event}\n` : ''}data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`,
  );

const typed = (events: { type: string }[]) => sse(events.map((event) => [event.type, event]));

function anthropic(script: Script, model: string): string[] {
  const start = {
    type: 'message_start',
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model,
      content: [],
      stop_reason: null,
      usage: { input_tokens: 11, output_tokens: 1 },
    },
  };
  const end = (reason: string) => [
    {
      type: 'message_delta',
      delta: { stop_reason: reason, stop_sequence: null },
      usage: { output_tokens: 7 },
    },
    { type: 'message_stop' },
  ];
  if (script.kind === 'refusal') return typed([start, ...end('refusal')]);
  const tool = script.kind === 'tool';
  return typed([
    start,
    {
      type: 'content_block_start',
      index: 0,
      content_block: tool
        ? { type: 'tool_use', id: 'toolu_1', name: 'lookup', input: {} }
        : { type: 'text', text: '' },
    },
    {
      type: 'content_block_delta',
      index: 0,
      delta: tool
        ? { type: 'input_json_delta', partial_json: '{"id":1}' }
        : { type: 'text_delta', text: 'Hello' },
    },
    { type: 'content_block_stop', index: 0 },
    ...end(tool ? 'tool_use' : 'end_turn'),
  ] as { type: string }[]);
}

function openai(script: Script, model: string): string[] {
  const response = { id: 'resp_1', object: 'response', model, output: [] };
  const usage = { input_tokens: 11, output_tokens: 7, total_tokens: 18 };
  const created = { type: 'response.created', response: { ...response, status: 'in_progress' } };
  const completed = (output: unknown[]) => ({
    type: 'response.completed',
    response: { ...response, status: 'completed', output, usage },
  });
  if (script.kind === 'refusal') {
    return typed([
      created,
      {
        type: 'response.content_part.added',
        part: { type: 'refusal', refusal: 'No.' },
        item_id: 'msg_1',
        output_index: 0,
        content_index: 0,
      },
      completed([]),
    ] as { type: string }[]);
  }
  if (script.kind === 'tool') {
    const item = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'lookup' };
    return typed([
      created,
      { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } },
      {
        type: 'response.function_call_arguments.delta',
        item_id: 'fc_1',
        output_index: 0,
        delta: '{"id":1}',
      },
      {
        type: 'response.function_call_arguments.done',
        item_id: 'fc_1',
        output_index: 0,
        name: 'lookup',
        arguments: '{"id":1}',
      },
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: { ...item, arguments: '{"id":1}' },
      },
      completed([{ ...item, arguments: '{"id":1}' }]),
    ] as { type: string }[]);
  }
  return typed([
    created,
    {
      type: 'response.output_text.delta',
      item_id: 'msg_1',
      output_index: 0,
      content_index: 0,
      delta: 'Hello',
    },
    completed([
      { type: 'message', id: 'msg_1', content: [{ type: 'output_text', text: 'Hello' }] },
    ]),
  ] as { type: string }[]);
}

function gemini(script: Script): string[] {
  const usageMetadata = { promptTokenCount: 11, candidatesTokenCount: 7, totalTokenCount: 18 };
  const part =
    script.kind === 'tool'
      ? { functionCall: { id: 'call_1', name: 'lookup', args: { id: 1 } } }
      : { text: 'Hello' };
  if (script.kind === 'refusal') {
    return sse([[undefined, { candidates: [{ finishReason: 'SAFETY' }], usageMetadata }]]);
  }
  return sse([
    [undefined, { candidates: [{ content: { role: 'model', parts: [part] } }] }],
    [undefined, { candidates: [{ finishReason: 'STOP' }], usageMetadata }],
  ]);
}

function openrouter(script: Script, model: string): string[] {
  const chunk = (choice: object, more: object = {}) => [
    undefined,
    {
      id: 'gen_1',
      object: 'chat.completion.chunk',
      created: 1,
      model,
      choices: [{ index: 0, finish_reason: null, ...choice }],
      ...more,
    },
  ];
  const usage = { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 };
  const delta =
    script.kind === 'tool'
      ? {
          role: 'assistant',
          tool_calls: [
            {
              index: 0,
              id: 'call_1',
              type: 'function',
              function: { name: 'lookup', arguments: '{"id":1}' },
            },
          ],
        }
      : script.kind === 'refusal'
        ? { role: 'assistant', refusal: 'No.' }
        : { role: 'assistant', content: 'Hello' };
  const reason =
    script.kind === 'tool' ? 'tool_calls' : script.kind === 'refusal' ? 'content_filter' : 'stop';
  return sse([
    chunk({ delta }),
    chunk({ delta: {}, finish_reason: reason }, { usage }),
    [undefined, '[DONE]'],
  ] as [string | undefined, unknown][]);
}

function ollama(script: Script, model: string): string[] {
  const line = (message: object, more: object = { done: false }) =>
    `${JSON.stringify({ model, created_at: '2026-01-01T00:00:00Z', message: { role: 'assistant', ...message }, ...more })}\n`;
  return [
    line(
      script.kind === 'tool'
        ? { content: '', tool_calls: [{ function: { name: 'lookup', arguments: { id: 1 } } }] }
        : { content: 'Hello' },
    ),
    line(
      { content: '' },
      { done: true, done_reason: 'stop', prompt_eval_count: 11, eval_count: 7 },
    ),
  ];
}

const WRITERS = { anthropic, openai, gemini, openrouter, ollama };

/** The body each API gives for an HTTP error. */
function errorBody(provider: ModelProvider, script: Script & { kind: 'status' }) {
  const message = script.message ?? 'stub failure';
  const type = script.type ?? 'stub_error';
  if (provider === 'anthropic') return { type: 'error', error: { type, message } };
  if (provider === 'openai') return { error: { type, code: script.type ?? null, message } };
  if (provider === 'gemini') return { error: { code: script.status, message, status: type } };
  if (provider === 'openrouter') return { error: { code: script.status, message } };
  return { error: message };
}

export function stubProvider(provider: ModelProvider) {
  const hits: Hit[] = [];
  let script: Script = { kind: 'text' };
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      hits.push({ path: new URL(request.url).pathname, headers: request.headers, body });
      const current = script;
      if (current.kind === 'status') {
        return Response.json(errorBody(provider, current), { status: current.status });
      }
      const chunks =
        current.kind === 'garbage'
          ? ['data: {not json\n\n']
          : WRITERS[provider](current, String(body.model ?? 'm'));
      const hang = current.kind === 'text' && current.hang;
      const stream = new ReadableStream({
        start(controller) {
          // A hanging answer sends what comes before the end and then nothing.
          const sent = hang ? chunks.slice(0, provider === 'anthropic' ? 3 : 2) : chunks;
          if (hang && (provider === 'gemini' || provider === 'openrouter')) sent.length = 1;
          if (hang && provider === 'ollama') sent.length = 1;
          for (const chunk of sent) controller.enqueue(new TextEncoder().encode(chunk));
          if (!hang) controller.close();
        },
      });
      const type = provider === 'ollama' ? 'application/x-ndjson' : 'text/event-stream';
      return new Response(stream, { headers: { 'content-type': type } });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    hits,
    play(next: Script) {
      script = next;
      hits.length = 0;
    },
    stop: () => server.stop(true),
  };
}
