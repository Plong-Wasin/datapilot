import { BlockList, isIP } from 'node:net';

/** As long as the API's `HTTP_IDLE_SECONDS`. The web image holds no workspace package to read it. */
export const IDLE_SECONDS = 120;

/** Whether an address is one of the reverse proxies in a comma separated list of addresses and ranges. */
export function trustedProxies(list: string | undefined): (address: string) => boolean {
  const found = new BlockList();
  for (const entry of (list ?? '').split(',').map((item) => item.trim())) {
    if (!entry) continue;
    const [address = '', prefix] = entry.split('/');
    const family = isIP(address) === 6 ? 'ipv6' : 'ipv4';
    if (prefix === undefined) found.addAddress(address, family);
    else found.addSubnet(address, Number(prefix), family);
  }
  return (address) =>
    isIP(address) !== 0 && found.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

/**
 * Forwards `/api/*` to the API. What the client says about its own address is dropped, so that the
 * API's sign-in limit counts real clients. Only a trusted reverse proxy is believed.
 */
export function proxyToApi(
  request: Request,
  apiUrl: string,
  peer: string | undefined,
  trusted: (address: string) => boolean = () => false,
) {
  const { pathname, search } = new URL(request.url);
  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.delete('connection');
  // The answer is passed on as it arrives, so it must not be compressed on the way.
  headers.delete('accept-encoding');
  const address = peer?.replace(/^::ffff:(?=\d+\.)/i, '');
  const chain = address && trusted(address) ? headers.get('x-forwarded-for') : null;
  headers.delete('x-forwarded-for');
  if (address) headers.set('x-forwarded-for', chain ? `${chain}, ${address}` : address);
  return fetch(new URL(pathname + search, apiUrl), {
    method: request.method,
    headers,
    body: request.body,
    redirect: 'manual',
    signal: request.signal,
  });
}

/** For pages and files. The API answers data only. */
export function secured(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set(
    'content-security-policy',
    "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
  );
  headers.set('x-content-type-options', 'nosniff');
  // An invitation link holds its token.
  headers.set('referrer-policy', 'no-referrer');
  const { status, statusText } = response;
  return new Response(response.body, { status, statusText, headers });
}

/** What the server answers when its own code throws: the same headers as any page. */
export function failed(error: unknown): Response {
  console.error(error);
  return secured(new Response('Internal server error', { status: 500 }));
}
