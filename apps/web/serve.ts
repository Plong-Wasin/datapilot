// Serves the production build: static files from dist/client, everything else rendered by the app.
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

const server = Bun.serve({
  hostname: process.env.WEB_HOST ?? '127.0.0.1',
  port: Number(process.env.WEB_PORT ?? 3001),
  fetch(request) {
    const { pathname } = new URL(request.url);
    const file = files.get(pathname);
    if (!file) return app.fetch(request);
    const immutable = pathname.startsWith('/assets/');
    return new Response(Bun.file(file), {
      headers: immutable ? { 'cache-control': 'public, max-age=31536000, immutable' } : {},
    });
  },
});
console.log(`web listening on ${server.url}`);
