import { afterAll, expect, test } from 'bun:test';
import { HTTP_IDLE_SECONDS } from '@datapilot/contracts';
import { DEFAULT_DATA_LIMITS } from '@datapilot/core';
import { IDLE_SECONDS, proxyToApi, secured, trustedProxies } from '../server/proxy';

const api = Bun.serve({
  port: 0,
  fetch: async (request) =>
    Response.json({
      path: new URL(request.url).pathname + new URL(request.url).search,
      forwarded: request.headers.get('x-forwarded-for'),
      cookie: request.headers.get('cookie'),
      body: await request.text(),
    }),
});
afterAll(() => api.stop(true));

test('forwards the request and replaces what the client claims about its address', async () => {
  const request = new Request('http://web.test/api/organizations?limit=1', {
    method: 'POST',
    headers: { 'x-forwarded-for': '203.0.113.9', cookie: 'session=1' },
    body: 'hello',
  });
  const response = await proxyToApi(request, api.url.href, '198.51.100.7');
  expect(await response.json()).toEqual({
    path: '/api/organizations?limit=1',
    forwarded: '198.51.100.7',
    cookie: 'session=1',
    body: 'hello',
  });
});

test('believes the address a trusted reverse proxy forwards, and nobody else', async () => {
  const trusted = trustedProxies('10.213.77.1, 192.0.2.0/24');
  const forwarded = async (peer: string) => {
    const headers = { 'x-forwarded-for': '203.0.113.9' };
    const request = new Request('http://web.test/api/x', { headers });
    return (await (await proxyToApi(request, api.url.href, peer, trusted)).json()).forwarded;
  };
  expect(await forwarded('10.213.77.1')).toBe('203.0.113.9, 10.213.77.1');
  expect(await forwarded('::ffff:192.0.2.7')).toBe('203.0.113.9, 192.0.2.7');
  expect(await forwarded('198.51.100.7')).toBe('198.51.100.7');
  expect(trustedProxies(undefined)('10.213.77.1')).toBe(false);
});

test('pages cannot be framed by another site, and keep their own headers', () => {
  const page = secured(
    new Response('x', { status: 404, headers: { 'cache-control': 'no-store' } }),
  );
  expect(page.status).toBe(404);
  expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  expect(page.headers.get('cache-control')).toBe('no-store');
});

test('neither server cuts off a query that takes as long as it may', () => {
  const { slotWaitMs, queryTimeoutMs } = DEFAULT_DATA_LIMITS;
  expect(HTTP_IDLE_SECONDS * 1000).toBeGreaterThan(2 * (slotWaitMs + queryTimeoutMs));
  expect(IDLE_SECONDS).toBe(HTTP_IDLE_SECONDS);
});
