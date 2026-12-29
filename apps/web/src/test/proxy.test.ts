import { afterAll, expect, test } from 'bun:test';
import { proxyToApi } from '../server/proxy';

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
