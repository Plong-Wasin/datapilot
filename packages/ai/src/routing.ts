import type { ModelProvider } from '@datapilot/contracts';
import { type AnyTextAdapter, EventType, type StreamChunk, type TextOptions } from '@tanstack/ai';
import { allowsFallback, classify, ModelError, type ModelErrorCode } from './errors.ts';
import { runError } from './guard.ts';

export type Candidate = {
  provider: ModelProvider;
  model: string;
  /** Built when the candidate's turn comes. Throws a `ModelError` when it cannot be used. */
  adapter: () => AnyTextAdapter | Promise<AnyTextAdapter>;
};

export type RoutingOptions = {
  /** How long a model may take to send its first piece of answer. */
  firstTokenTimeoutMs?: number;
  /** Told about each model that failed, with a clean code. */
  onFailure?: (failed: { provider: ModelProvider; model: string; code: ModelErrorCode }) => void;
};

/** Events that are part of an answer. Once one is out, no other model may take over. */
const ANSWER = new Set<string>([
  EventType.TEXT_MESSAGE_CONTENT,
  EventType.TOOL_CALL_START,
  EventType.REASONING_MESSAGE_CONTENT,
  EventType.RUN_FINISHED,
]);

class TimedOut extends Error {}

/**
 * One adapter over an ordered list of models, for one agent run. A provider failure before any of
 * the answer moves on to the next model; after that the run stays with the model that answered.
 */
export function createRoutedAdapter(candidates: Candidate[], routing: RoutingOptions = {}) {
  const [primary] = candidates;
  if (!primary) throw new ModelError('failed');
  const timeoutMs = routing.firstTokenTimeoutMs ?? 120_000;
  let chosen: Candidate | undefined;
  const built = new Map<Candidate, AnyTextAdapter>();

  async function build(candidate: Candidate) {
    const found = built.get(candidate) ?? (await candidate.adapter());
    built.set(candidate, found);
    return found;
  }

  const remaining = () => (chosen ? [chosen] : candidates);

  const failed = ({ provider, model }: Candidate, code: ModelErrorCode) =>
    routing.onFailure?.({ provider, model, code });

  async function* chatStream(
    options: TextOptions<Record<string, unknown>>,
  ): AsyncGenerator<StreamChunk> {
    const list = remaining();
    const outer = options.request?.signal ?? undefined;
    for (const [index, candidate] of list.entries()) {
      const last = index === list.length - 1;
      const held: StreamChunk[] = [];
      const timer = new AbortController();
      const signal = outer ? AbortSignal.any([outer, timer.signal]) : timer.signal;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let code: ModelErrorCode | undefined;
      let started = chosen !== undefined;
      let stream: AsyncIterator<StreamChunk> | undefined;
      try {
        const adapter = await build(candidate);
        stream = adapter
          .chatStream({ ...options, request: { ...options.request, signal } })
          [Symbol.asyncIterator]() as AsyncIterator<StreamChunk>;
        const late = new Promise<never>((_, reject) => {
          if (started) return;
          timeout = setTimeout(() => {
            timer.abort();
            reject(new TimedOut());
          }, timeoutMs);
        });
        late.catch(() => {});
        while (true) {
          const next = await (started ? stream.next() : Promise.race([stream.next(), late]));
          if (next.done) break;
          const chunk = next.value;
          if (chunk.type === EventType.RUN_ERROR) {
            code = (chunk.code as ModelErrorCode | undefined) ?? 'failed';
            break;
          }
          if (started) {
            yield chunk;
            continue;
          }
          held.push(chunk);
          if (ANSWER.has(chunk.type)) {
            started = true;
            chosen = candidate;
            clearTimeout(timeout);
            yield* held.splice(0);
          }
        }
      } catch (error) {
        code = error instanceof TimedOut ? 'timeout' : classify(error);
      } finally {
        clearTimeout(timeout);
        // Not awaited: a provider that stopped answering may never finish closing.
        stream?.return?.()?.catch(() => {});
      }
      // Some libraries end the stream quietly when aborted.
      if (!started && timer.signal.aborted) code = 'timeout';
      if (outer?.aborted) code = 'aborted';
      if (!code) {
        yield* held;
        return;
      }
      failed(candidate, code);
      if (!started && !last && allowsFallback(code)) continue;
      yield* held;
      yield runError(code, candidate.model);
      return;
    }
  }

  async function structuredOutput(request: Parameters<AnyTextAdapter['structuredOutput']>[0]) {
    const list = remaining();
    for (const [index, candidate] of list.entries()) {
      try {
        const adapter = await build(candidate);
        const result = await adapter.structuredOutput(request);
        chosen = candidate;
        return result;
      } catch (error) {
        const code = classify(error);
        failed(candidate, code);
        if (chosen || index === list.length - 1 || !allowsFallback(code)) {
          throw new ModelError(code);
        }
      }
    }
    throw new ModelError('failed');
  }

  const adapter = {
    kind: 'text',
    name: primary.provider,
    model: primary.model,
    '~types': undefined as never,
    chatStream,
    structuredOutput,
  } as AnyTextAdapter;

  return {
    adapter,
    /** The model that answered, for the record of the run. Unset until one did. */
    used: () => chosen && { provider: chosen.provider, model: chosen.model },
  };
}
