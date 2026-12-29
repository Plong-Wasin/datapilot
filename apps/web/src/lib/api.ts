import type { App } from '@datapilot/api';
import { treaty } from '@elysiajs/eden';

/** One origin: the web server and the Vite dev server both proxy `/api/*` to the API. */
const origin = typeof window === 'undefined' ? 'http://localhost:3001' : window.location.origin;

/** Typed client: routes and response shapes come from the API's own types. */
export const client = treaty<App>(origin, {
  // Eden would turn any text that looks like a date into a `Date`, a value of a result included.
  parseDate: false,
  fetcher: ((input, init) => globalThis.fetch(input, init)) as typeof fetch,
});

/** A refusal or failure, by the code the API answered with. */
export class ApiError extends Error {
  override name = 'ApiError';

  constructor(
    readonly status: number,
    readonly code: string,
    message = code,
    /** Ids the screen needs to point at what stood in the way. */
    readonly details?: Record<string, string>,
  ) {
    super(message);
  }
}

function toError(status: number, body: unknown): ApiError {
  const found = (body ?? {}) as {
    error?: { code?: string; message?: string; details?: Record<string, string> };
    code?: string;
  };
  const code = found.error?.code ?? found.code;
  if (status === 429) return new ApiError(status, 'TOO_MANY_REQUESTS');
  return new ApiError(status, code ?? 'generic', found.error?.message, found.error?.details);
}

/** A response as it arrives: with `parseDate` off, what the API typed as a `Date` is text. */
export type Wire<T> = T extends Date
  ? string
  : T extends readonly unknown[]
    ? { [K in keyof T]: Wire<T[K]> }
    : T extends object
      ? { [K in keyof T]: Wire<T[K]> }
      : T;

type Answer<T> = { data: T; error: { status: unknown; value: unknown } | null; status: number };

/** The data of an API call, or an `ApiError` thrown. */
export async function call<T>(request: Promise<Answer<T>>): Promise<Wire<NonNullable<T>>> {
  let answer: Answer<T>;
  try {
    answer = await request;
  } catch {
    throw new ApiError(0, 'network');
  }
  // Eden reports a failed connection as an error with status 503 and an `Error` as its value.
  if (answer.error) {
    if (answer.error.value instanceof Error) throw new ApiError(0, 'network');
    throw toError(answer.status, answer.error.value);
  }
  return answer.data as Wire<NonNullable<T>>;
}

export type Session = { user: { id: string; name: string; email: string } };

/** Identity endpoints are Better Auth's own, outside the typed client. */
async function auth(path: string, body?: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(`${origin}/api/auth${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw toError(response.status, data);
  return data;
}

export const signUp = (input: { name: string; email: string; password: string }) =>
  auth('/sign-up/email', input);
export const signIn = (input: { email: string; password: string }) => auth('/sign-in/email', input);
export const signOut = () => auth('/sign-out', {});
export const getSession = () => auth('/get-session') as Promise<Session | null>;
