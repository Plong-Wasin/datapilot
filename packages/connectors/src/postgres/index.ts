import { isIP, Socket } from 'node:net';
import { checkServerIdentity } from 'node:tls';
import pg from 'pg';
import { ConnectorError } from '../errors.ts';
import { resolveAddress } from '../network.ts';
import {
  type Connector,
  type ConnectorOptions,
  type ConnectorSettings,
  DEFAULT_LIMITS,
  Operations,
  type QueryResult,
  type ResultColumn,
  RowCollector,
  type StopReason,
  stopError,
  unlessStopped,
} from '../types.ts';
import { toConnectorError } from './errors.ts';
import { findWritePrivileges } from './privileges.ts';
import { readSchema } from './schema.ts';
import { logicalType, normalise } from './values.ts';

interface Session {
  client: pg.Client;
  socket: Socket;
  address: string;
}

function tlsOptions({ host, tls = 'verify', ca }: ConnectorSettings) {
  if (tls === 'off') return false;
  if (tls === 'unverified') return { rejectUnauthorized: false };
  // The socket goes to an address, so the certificate is checked against the name given.
  return {
    rejectUnauthorized: true,
    ca,
    servername: isIP(host) ? undefined : host,
    checkServerIdentity: (_: string, certificate: Parameters<typeof checkServerIdentity>[1]) =>
      checkServerIdentity(host, certificate),
  };
}

/** Asks the server to stop what the session is running. */
function sendCancel({ client, address }: Session, port: number) {
  const { processID, secretKey } = client as unknown as { processID: number; secretKey: number };
  const connection = new pg.Connection() as unknown as {
    connect(port: number, host: string): void;
    cancel(processID: number, secretKey: number): void;
    on(event: string, listener: () => void): void;
  };
  connection.on('error', () => {});
  connection.on('connect', () => connection.cancel(processID, secretKey));
  connection.connect(port, address);
}

/** Runs the statement, keeping rows until it ends or is stopped. */
function stream(
  session: Session,
  port: number,
  sql: string,
  collector: RowCollector,
  stop: AbortController,
): Promise<QueryResult> {
  const { client, socket } = session;
  return new Promise((resolve, reject) => {
    let columns: ResultColumn[] | undefined;
    const describe = (fields: pg.FieldDef[]) => {
      columns ??= fields.map((field) => ({
        name: field.name,
        type: logicalType(field.dataTypeID),
      }));
      return columns;
    };
    const query = new pg.Query<unknown[]>({
      text: sql,
      rowMode: 'array',
      // The extended protocol takes exactly one statement.
      queryMode: 'extended',
      types: { getTypeParser: () => (text: string) => text },
    } as pg.QueryArrayConfig);

    const received = socket.bytesRead;
    const flood = setInterval(() => {
      if (socket.bytesRead - received <= collector.wireLimit) return;
      collector.truncated = true;
      stop.abort('limit' satisfies StopReason);
      socket.destroy();
    }, 10);

    let retry: ReturnType<typeof setInterval> | undefined;
    const cancel = () => {
      let attempts = 0;
      sendCancel(session, port);
      // A request that arrives before the statement starts is ignored, so it is repeated.
      retry = setInterval(() => {
        sendCancel(session, port);
        if (++attempts > 20) socket.destroy();
      }, 100);
    };
    stop.signal.addEventListener('abort', cancel, { once: true });

    const settle = (error?: unknown) => {
      clearInterval(flood);
      clearInterval(retry);
      stop.signal.removeEventListener('abort', cancel);
      const stopped = stopError(stop.signal);
      if (stopped) reject(stopped);
      else if (error && !collector.truncated) reject(error);
      else {
        resolve({ columns: columns ?? [], rows: collector.rows, truncated: collector.truncated });
      }
    };

    query.on('row', (row: unknown[], result?: pg.ResultBuilder) => {
      const described = describe(result?.fields ?? []);
      if (collector.truncated) return;
      const values = row.map((value, i) =>
        normalise(value as string | null, described[i]?.type ?? 'other'),
      );
      if (!collector.add(values)) stop.abort('limit' satisfies StopReason);
    });
    query.on('end', (result: pg.ResultBuilder) => {
      describe(result.fields);
      settle();
    });
    query.on('error', (error) => settle(error));
    client.query(query);
  });
}

export function createPostgresConnector(
  settings: ConnectorSettings,
  { network }: ConnectorOptions,
): Connector {
  const operations = new Operations();

  /** A fresh connection per operation, so that nothing one statement sets outlives it. */
  async function withSession<T>(
    stop: AbortController,
    timeoutMs: number,
    work: (session: Session) => Promise<T>,
  ): Promise<T> {
    let socket: Socket | undefined;
    try {
      const address = await unlessStopped(stop.signal, resolveAddress(settings.host, network));
      const dialled = new Socket();
      socket = dialled;
      const client = new pg.Client({
        host: address,
        port: settings.port,
        database: settings.database,
        user: settings.user,
        password: settings.password,
        ssl: tlsOptions(settings),
        stream: () => dialled,
        application_name: 'datapilot',
      });
      // Failures reach the caller through the pending promise.
      client.on('error', () => {});
      await unlessStopped(stop.signal, client.connect());
      // The last statement takes the transaction's snapshot, after which PostgreSQL
      // no longer lets it be switched to read-write.
      await unlessStopped(
        stop.signal,
        client.query(`
          set search_path = pg_catalog;
          -- The guard reads literals this way, so the server must too.
          set standard_conforming_strings = on;
          set datestyle = 'ISO, YMD';
          set timezone = 'UTC';
          set statement_timeout = ${Math.ceil(timeoutMs)};
          begin read only;
          select 1`),
      );
      return await work({ client, socket: dialled, address });
    } catch (error) {
      throw stopError(stop.signal) ?? toConnectorError(error);
    } finally {
      // Closing the connection rolls the transaction back.
      socket?.destroy();
    }
  }

  return {
    testConnection: (options = {}) =>
      operations.run(options, (stop) =>
        withSession(stop, options.timeoutMs ?? DEFAULT_LIMITS.timeoutMs, ({ client }) =>
          unlessStopped(
            stop.signal,
            (async () => {
              const writePrivileges = await findWritePrivileges(client);
              const version = await client.query<{ server_version: string }>('show server_version');
              return {
                serverVersion: version.rows[0]?.server_version ?? '',
                canWrite: writePrivileges.length > 0,
                writePrivileges,
              };
            })(),
          ),
        ),
      ),

    readSchema: (options = {}) =>
      operations.run(options, (stop) =>
        withSession(stop, options.timeoutMs ?? DEFAULT_LIMITS.timeoutMs, ({ client }) =>
          unlessStopped(stop.signal, readSchema(client)),
        ),
      ),

    runQuery: (sql, options = {}) =>
      operations.run(options, (stop) => {
        const {
          timeoutMs = DEFAULT_LIMITS.timeoutMs,
          maxRows = DEFAULT_LIMITS.maxRows,
          maxBytes = DEFAULT_LIMITS.maxBytes,
        } = options;
        return withSession(stop, timeoutMs, async (session) => {
          const privileges = await unlessStopped(stop.signal, findWritePrivileges(session.client));
          if (privileges.length > 0) throw new ConnectorError('write_capable');
          const stopped = stopError(stop.signal);
          if (stopped) throw stopped;
          // Settles only once the server has ended the statement.
          const collector = new RowCollector(maxRows, maxBytes);
          return stream(session, settings.port, sql, collector, stop);
        });
      }),

    close: async () => operations.close(),
  };
}
