/** As long as the API's `HTTP_IDLE_SECONDS`. The web image holds no workspace package to read it. */
export const IDLE_SECONDS = 120;

/**
 * Forwards `/api/*` to the API. The client's own `x-forwarded-for` is dropped and the address it
 * connected from put in its place, so the API's sign-in limit counts real clients.
 */
export function proxyToApi(request: Request, apiUrl: string, peer: string | undefined) {
  const { pathname, search } = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.delete('connection');
  // The answer is passed on as it arrives, so it must not be compressed on the way.
  headers.delete('accept-encoding');
  headers.delete('x-forwarded-for');
  if (peer) headers.set('x-forwarded-for', peer);
  return fetch(new URL(pathname + search, apiUrl), {
    method: request.method,
    headers,
    body: request.body,
    redirect: 'manual',
    signal: request.signal,
  });
}
