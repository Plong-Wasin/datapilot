import { expect, test } from 'bun:test';
import { createRequire } from 'node:module';
import { ADMIN_URL } from './testing.ts';

// The driver of `mssql`, which is no dependency of ours by itself.
const { Connection, Request } = createRequire(import.meta.resolve('mssql'))('tedious');

// Without our patch the driver throws outside every promise here, which ends the process.
test('a connection closed while the end of a response is read does not crash', async () => {
  const server = new URL(ADMIN_URL);
  const connection = new Connection({
    server: server.hostname,
    authentication: {
      type: 'default',
      options: { userName: server.username, password: decodeURIComponent(server.password) },
    },
    options: { port: Number(server.port), encrypt: true, trustServerCertificate: true },
  });
  await new Promise<void>((resolve, reject) => {
    connection.connect((error?: Error) => (error ? reject(error) : resolve()));
  });
  const outcome = await new Promise((resolve) => {
    const request = new Request('select 1 as a', (error?: { code: string }) =>
      resolve(error?.code),
    );
    request.once('done', () => connection.close());
    connection.execSqlBatch(request);
  });
  expect(outcome).toBe('ECLOSE');
  // The end of the response is handled after the callback.
  await Bun.sleep(50);
});
