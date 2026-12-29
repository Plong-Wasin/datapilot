const MESSAGES = {
  rate_limited: 'The model provider is limiting requests. Try again shortly.',
  overloaded: 'The model provider is overloaded. Try again shortly.',
  timeout: 'The model provider took too long to answer.',
  provider_error: 'The model provider had an internal error.',
  unreachable: 'The model provider could not be reached.',
  address_refused: 'DataPilot is not allowed to connect to this model provider address.',
  auth_failed: 'The model provider refused the key.',
  model_not_found: 'The model provider does not know this model.',
  context_too_long: 'The conversation is too long for this model.',
  refused: 'The model declined to answer.',
  bad_request: 'The model provider rejected the request.',
  aborted: 'The request was cancelled.',
  failed: 'The model request failed.',
} as const;

export type ModelErrorCode = keyof typeof MESSAGES;

/** The only error that leaves this package: a fixed message, never a provider's own text. */
export class ModelError extends Error {
  override name = 'ModelError';

  constructor(readonly code: ModelErrorCode) {
    super(MESSAGES[code]);
  }
}

/** Failures of the provider, after which another model may take over. */
const FAILOVER = new Set<ModelErrorCode>([
  'rate_limited',
  'overloaded',
  'timeout',
  'provider_error',
  'unreachable',
]);
export const allowsFallback = (code: ModelErrorCode) => FAILOVER.has(code);

/** Error types and codes the providers put in a response or in the middle of a stream. */
const NAMES: Record<string, ModelErrorCode> = {
  rate_limit_error: 'rate_limited',
  rate_limit_exceeded: 'rate_limited',
  overloaded_error: 'overloaded',
  timeout_error: 'timeout',
  api_error: 'provider_error',
  server_error: 'provider_error',
  authentication_error: 'auth_failed',
  permission_error: 'auth_failed',
  invalid_api_key: 'auth_failed',
  not_found_error: 'model_not_found',
  model_not_found: 'model_not_found',
  invalid_request_error: 'bad_request',
  context_overflow: 'context_too_long',
  context_length_exceeded: 'context_too_long',
  refusal: 'refused',
  content_filter: 'refused',
  aborted: 'aborted',
  RESOURCE_EXHAUSTED: 'rate_limited',
  UNAVAILABLE: 'overloaded',
  DEADLINE_EXCEEDED: 'timeout',
  INTERNAL: 'provider_error',
};

function fromStatus(status: number): ModelErrorCode | undefined {
  if (status === 401 || status === 403) return 'auth_failed';
  if (status === 404) return 'model_not_found';
  if (status === 408 || status === 504) return 'timeout';
  if (status === 429) return 'rate_limited';
  if (status === 503 || status === 529) return 'overloaded';
  if (status >= 500) return 'provider_error';
  if (status >= 400) return 'bad_request';
  return undefined;
}

const field = (value: unknown, key: string): unknown =>
  value !== null && typeof value === 'object' ? Reflect.get(value, key) : undefined;

function responseError(message: unknown): unknown {
  if (typeof message !== 'string' || !message.startsWith('{')) return undefined;
  try {
    return field(JSON.parse(message), 'error');
  } catch {
    return undefined;
  }
}

/**
 * A clean code for whatever an adapter threw or put in a `RUN_ERROR`. `status` is the HTTP status
 * seen on the wire, for adapters that drop it from the error.
 */
export function classify(failure: unknown, status?: number): ModelErrorCode {
  if (failure instanceof ModelError) return failure.code;
  // Gemini puts its whole error response in the message and gives no code beside it.
  const body = responseError(field(failure, 'message'));
  if (body && field(failure, 'code') !== 'context_overflow') {
    return classify(body, status ?? Number(field(body, 'code')));
  }
  const names = [
    field(failure, 'code'),
    field(failure, 'errorType'),
    field(failure, 'type'),
    field(field(failure, 'error'), 'type'),
    field(field(failure, 'rawEvent'), 'type'),
    field(field(failure, 'rawEvent'), 'status'),
    field(field(field(failure, 'rawEvent'), 'error'), 'type'),
  ].filter((name) => typeof name === 'string' || typeof name === 'number');
  const known = names.map((name) => NAMES[String(name)]);
  // These say more than the status of the response that carried them.
  const specific = known.find(
    (code) => code === 'context_too_long' || code === 'refused' || code === 'aborted',
  );
  if (specific) return specific;
  const statuses = [status, field(failure, 'status'), ...names].map(Number);
  for (const found of statuses) {
    const code = Number.isInteger(found) && found < 600 ? fromStatus(found) : undefined;
    if (code) return code;
  }
  const byName = known.find((code) => code !== undefined);
  if (byName) return byName;
  const message = String(field(failure, 'message') ?? '');
  if (/timed? ?out/i.test(message)) return 'timeout';
  if (/connection error|fetch failed|unable to connect|ECONNREFUSED/i.test(message)) {
    return 'unreachable';
  }
  return 'failed';
}
