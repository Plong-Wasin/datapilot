import { type AnyTextAdapter, EventType, type StreamChunk, type TextOptions } from '@tanstack/ai';
import { classify, ModelError } from './errors.ts';

export type Fetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * Provider libraries log their failures, with the provider's own text in them. That text can quote
 * a key, so they get a logger that writes nothing; the code of the failure is returned instead.
 */
const SILENT = new Proxy({}, { get: () => () => {} }) as unknown as TextOptions<
  Record<string, never>
>['logger'];

export function runError(code: ModelError['code'], model: string): StreamChunk {
  const { message } = new ModelError(code);
  return {
    type: EventType.RUN_ERROR,
    model,
    timestamp: Date.now(),
    message,
    code,
    error: { message, code },
  } as StreamChunk;
}

const finishReason = (chunk: StreamChunk) =>
  (chunk as { metadata?: { tanstack?: { finishReason?: string } } }).metadata?.tanstack
    ?.finishReason ?? (chunk as { finishReason?: string }).finishReason;

/**
 * The adapter with every failure turned into a clean one: no provider text, no response body, no
 * log line. `transport` changes how requests are sent.
 */
export function guard(
  library: object,
  transport: (send: Fetch) => Fetch = (send) => send,
): AnyTextAdapter {
  // Each library types its adapter by the model names it knows; here the name is free text.
  const inner = library as AnyTextAdapter;
  /** The options the inner adapter sees, and the HTTP status its last request got. */
  function prepare(options: TextOptions<Record<string, unknown>>) {
    const seen: { status?: number; failure?: ModelError } = {};
    const wrapFetch = (base: Fetch): Fetch => {
      const send = transport(options.wrapFetch ? options.wrapFetch(base as typeof fetch) : base);
      return async (input, init) => {
        try {
          // A redirect would carry the key to an address nobody chose.
          const response = await send(input, { ...init, redirect: 'error' });
          seen.status = response.ok ? undefined : response.status;
          return response;
        } catch (error) {
          if (error instanceof ModelError) seen.failure = error;
          else if (!(error instanceof Error && error.name === 'AbortError')) {
            seen.failure = new ModelError('unreachable');
          }
          throw error;
        }
      };
    };
    return {
      seen,
      options: {
        ...options,
        model: inner.model,
        logger: SILENT,
        wrapFetch: wrapFetch as unknown as TextOptions<Record<string, unknown>>['wrapFetch'],
      },
    };
  }

  const code = (failure: unknown, seen: ReturnType<typeof prepare>['seen'], aborted: boolean) =>
    aborted ? 'aborted' : (seen.failure?.code ?? classify(failure, seen.status));

  return {
    kind: 'text',
    name: inner.name,
    model: inner.model,
    '~types': inner['~types'],
    async *chatStream(options: TextOptions<Record<string, unknown>>) {
      const prepared = prepare(options);
      const aborted = () => options.request?.signal?.aborted === true;
      try {
        for await (const chunk of inner.chatStream(prepared.options)) {
          if (chunk.type === EventType.RUN_ERROR) {
            yield runError(code(chunk, prepared.seen, aborted()), inner.model);
            return;
          }
          // A filtered answer ends like any other one; it is a refusal all the same.
          if (chunk.type === EventType.RUN_FINISHED && finishReason(chunk) === 'content_filter') {
            yield runError('refused', inner.model);
            return;
          }
          yield chunk;
        }
      } catch (error) {
        yield runError(code(error, prepared.seen, aborted()), inner.model);
      }
    },
    async structuredOutput(request: Parameters<AnyTextAdapter['structuredOutput']>[0]) {
      const prepared = prepare(request.chatOptions);
      try {
        return await inner.structuredOutput({ ...request, chatOptions: prepared.options });
      } catch (error) {
        const aborted = request.chatOptions.request?.signal?.aborted === true;
        throw new ModelError(code(error, prepared.seen, aborted));
      }
    },
  } as AnyTextAdapter;
}
