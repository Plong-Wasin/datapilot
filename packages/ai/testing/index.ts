import { type AnyTextAdapter, EventType, type StreamChunk, type TextOptions } from '@tanstack/ai';
import { ModelError, type ModelErrorCode } from '../src/errors.ts';
import { runError } from '../src/guard.ts';

export type FakeStep =
  | { text: string }
  | { tool: string; input: unknown }
  | { delayMs: number }
  | { fail: ModelErrorCode };

/** What one call of the fake model does. */
export type FakeTurn = {
  steps: FakeStep[];
  usage?: { promptTokens: number; completionTokens: number };
};

/**
 * A scripted model for tests: each call plays the next turn. It exists only under this `testing`
 * entry point, is no provider a connection can name, and refuses to be built in production.
 */
export function createFakeAdapter(
  turns: FakeTurn[],
  env: Record<string, string | undefined> = process.env,
) {
  if (env.NODE_ENV === 'production') {
    throw new Error('the fake model adapter cannot be used in production');
  }
  const calls: TextOptions<Record<string, unknown>>[] = [];
  const next = (options: TextOptions<Record<string, unknown>>) => {
    calls.push(options);
    const turn = turns[calls.length - 1];
    if (!turn) throw new Error('the fake model has no turn left');
    return turn;
  };
  const model = 'fake-model';

  async function* chatStream(options: TextOptions<Record<string, unknown>>) {
    const turn = next(options);
    const signal = options.request?.signal;
    const base = { model, timestamp: Date.now() };
    const ids = { runId: crypto.randomUUID(), threadId: options.threadId ?? 'thread' };
    const chunk = (value: object) => ({ ...base, ...value }) as unknown as StreamChunk;
    yield chunk({ type: EventType.RUN_STARTED, ...ids });
    let tools = false;
    for (const step of turn.steps) {
      if ('delayMs' in step) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, step.delayMs);
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      if (signal?.aborted) return;
      if ('fail' in step) {
        yield runError(step.fail, model);
        return;
      }
      if ('text' in step) {
        const messageId = crypto.randomUUID();
        yield chunk({ type: EventType.TEXT_MESSAGE_START, messageId, role: 'assistant' });
        yield chunk({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId,
          delta: step.text,
          content: step.text,
        });
        yield chunk({ type: EventType.TEXT_MESSAGE_END, messageId });
      }
      if ('tool' in step) {
        tools = true;
        const toolCallId = crypto.randomUUID();
        const args = JSON.stringify(step.input);
        yield chunk({
          type: EventType.TOOL_CALL_START,
          toolCallId,
          toolCallName: step.tool,
          toolName: step.tool,
        });
        yield chunk({ type: EventType.TOOL_CALL_ARGS, toolCallId, delta: args, args });
        yield chunk({ type: EventType.TOOL_CALL_END, toolCallId, toolName: step.tool });
      }
    }
    const usage = turn.usage ?? { promptTokens: 1, completionTokens: 1 };
    yield chunk({
      type: EventType.RUN_FINISHED,
      ...ids,
      finishReason: tools ? 'tool_calls' : 'stop',
      usage: { ...usage, totalTokens: usage.promptTokens + usage.completionTokens },
    });
  }

  const adapter = {
    kind: 'text',
    name: 'fake',
    model,
    '~types': undefined as never,
    chatStream,
    async structuredOutput({ chatOptions }) {
      let text = '';
      for (const step of next(chatOptions).steps) {
        if ('fail' in step) throw new ModelError(step.fail);
        if ('text' in step) text += step.text;
      }
      return { data: JSON.parse(text), rawText: text };
    },
  } as AnyTextAdapter;

  return { adapter, calls };
}
