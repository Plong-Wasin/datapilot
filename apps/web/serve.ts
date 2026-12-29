// Serves the production build: `/api/*` to the API, static files from dist/client, everything else
// rendered by the app.
import { IDLE_SECONDS, proxyToApi, secured, trustedProxies } from './src/server/proxy.ts';

const root = new URL('./dist/', import.meta.url);
const app = (await import(new URL('server/server.js', root).href)).default as {
  fetch: (request: Request) => Promise<Response>;
};

// Only files found at start are served, so no request path ever reaches the file system.
const files = new Map<string, string>();
const client = Bun.fileURLToPath(new URL('client/', root));
for await (const file of new Bun.Glob('**/*').scan({ cwd: client })) {
  files.set(`/${file}`, `${client}${file}`);
}

const apiUrl = process.env.API_URL ?? `http://127.0.0.1:${process.env.API_PORT ?? 3000}`;

const trusted = trustedProxies(process.env.WEB_TRUSTED_PROXIES);

const server = Bun.serve({
  hostname: process.env.WEB_HOST ?? '127.0.0.1',
  port: Number(process.env.WEB_PORT ?? 3001),
  idleTimeout: IDLE_SECONDS,
  async fetch(request, server) {
    const { pathname } = new URL(request.url);
    if (pathname.startsWith('/api/')) {
      // An event stream may stay quiet for longer than the idle timeout.
      if (request.headers.get('accept') === 'text/event-stream') server.timeout(request, 0);
      // A model test waits up to 20 seconds for the provider.
      else if (pathname.endsWith('/model-test')) server.timeout(request, 30);
      try {
        return await proxyToApi(request, apiUrl, server.requestIP(request)?.address, trusted);
      } catch {
        const error = { code: 'API_UNAVAILABLE', message: 'The API cannot be reached' };
        return Response.json({ error }, { status: 502 });
      }
    }
    const file = files.get(pathname);
    if (!file) return secured(await app.fetch(request));
    const immutable = pathname.startsWith('/assets/');
    return secured(
      new Response(Bun.file(file), {
        headers: immutable ? { 'cache-control': 'public, max-age=31536000, immutable' } : {},
      }),
    );
  },
});
console.log(`web listening on ${server.url}`);
