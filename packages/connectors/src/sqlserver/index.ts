import { connect, type Socket } from 'node:net';
import sql from 'mssql';
import { ConnectorError } from '../errors.ts';
import { TSQL_SESSION_SETTINGS } from '../guard/index.ts';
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
  pool: sql.ConnectionPool;
  socket: () => Socket | undefined;
}

/** Runs the statement in the given request, keeping rows until it ends or is stopped. */
function stream(
  session: Session,
  request: sql.Request,
  text: string,
  collector: RowCollector,
  stop: AbortController,
): Promise<QueryResult> {
  return new Promise((resolve, reject) => {
    let columns: ResultColumn[] | undefined;
    let failure: unknown;
    let resultSets = 0;
    const socket = session.socket();
    const received = socket?.bytesRead ?? 0;
    const flood = setInterval(() => {
      if ((socket?.bytesRead ?? 0) - received <= collector.wireLimit) return;
      collector.truncated = true;
      stop.abort('limit' satisfies StopReason);
      socket?.destroy();
    }, 10);

    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => {
      request.cancel();
      // A server that does not acknowledge is cut off.
      giveUp = setTimeout(() => socket?.destroy(), 3000);
    };
    stop.signal.addEventListener('abort', cancel, { once: true });

    request.stream = true;
    request.arrayRowMode = true;
    request.on('recordset', (described: (sql.IColumnMetadata[string] & { name: string })[]) => {
      // One statement gives one result set. More means the server read the text differently.
      if (++resultSets > 1) return;
      columns = described.map(({ name, type }) => ({ name, type: logicalType(type) }));
    });
    request.on('row', (row: unknown) => {
      if (resultSets > 1 || collector.truncated) return;
      // `FOR JSON` and `FOR XML` rows come as an object.
      const cells = Array.isArray(row) ? row : Object.values(row as object);
      const values = cells.map((cell, i) => normalise(cell, columns?.[i]?.type ?? 'other'));
      if (!collector.add(values)) stop.abort('limit' satisfies StopReason);
    });
    request.on('error', (error) => {
      failure ??= error;
    });
    request.on('done', () => {
      clearInterval(flood);
      clearTimeout(giveUp);
      stop.signal.removeEventListener('abort', cancel);
      const stopped = stopError(stop.signal);
      if (stopped) reject(stopped);
      else if (resultSets > 1) reject(new ConnectorError('query_failed'));
      else if (failure && !collector.truncated) reject(failure);
      else {
        resolve({ columns: columns ?? [], rows: collector.rows, truncated: collector.truncated });
      }
    });
    // Outcomes arrive as events in stream mode.
    void request.query(text);
  });
}

export function createSqlServerConnector(
  settings: ConnectorSettings,
  { network }: ConnectorOptions,
): Connector {
  const operations = new Operations();
  const { tls = 'verify', ca } = settings;

  /** A fresh connection per operation, so that nothing one statement sets outlives it. */
  async function withSession<T>(
    stop: AbortController,
    timeoutMs: number,
    work: (session: Session) => Promise<T>,
  ): Promise<T> {
    let pool: sql.ConnectionPool | undefined;
    let socket: Socket | undefined;
    try {
      const address = await unlessStopped(stop.signal, resolveAddress(settings.host, network));
      pool = new sql.ConnectionPool({
        // The name, which TLS verification uses. The socket below goes to the checked address.
        server: settings.host,
        port: settings.port,
        database: settings.database,
        user: settings.user,
        password: settings.password,
        connectionTimeout: Math.ceil(timeoutMs),
        // The operation's own timer stops the statement first.
        requestTimeout: Math.ceil(timeoutMs) + 5000,
        pool: { max: 1, min: 0 },
        options: {
          encrypt: tls !== 'off',
          trustServerCertificate: tls !== 'verify',
          cryptoCredentialsDetails: ca ? { ca } : {},
          appName: 'datapilot',
          enableQuotedIdentifier: true,
          useUTC: true,
          lowerCaseGuids: true,
          connector: async () => {
            socket = connect({ host: address, port: settings.port });
            const dialled = socket;
            await new Promise<void>((resolve, reject) => {
              dialled.once('connect', resolve);
              dialled.once('error', reject);
            });
            return dialled;
          },
        },
      } as sql.config);
      // Failures reach the caller through the pending promise.
      pool.on('error', () => {});
      await unlessStopped(stop.signal, pool.connect());
      return await work({ pool, socket: () => socket });
    } catch (error) {
      throw stopError(stop.signal) ?? toConnectorError(error);
    } finally {
      // Not awaited: a connection that is still opening would hold the caller up.
      void pool?.close().catch(() => {});
      if (stop.signal.aborted) socket?.destroy();
    }
  }

  return {
    testConnection: (options = {}) =>
      operations.run(options, (stop) =>
        withSession(stop, options.timeoutMs ?? DEFAULT_LIMITS.timeoutMs, ({ pool }) =>
          unlessStopped(
            stop.signal,
            (async () => {
              const writePrivileges = await findWritePrivileges(pool.request());
              const version = await pool
                .request()
                .query<{ version: string }>(
                  "select cast(serverproperty('ProductVersion') as nvarchar(128)) as version",
                );
              return {
                serverVersion: version.recordset[0]?.version ?? '',
                canWrite: writePrivileges.length > 0,
                writePrivileges,
              };
            })(),
          ),
        ),
      ),

    readSchema: (options = {}) =>
      operations.run(options, (stop) =>
        withSession(stop, options.timeoutMs ?? DEFAULT_LIMITS.timeoutMs, ({ pool }) =>
          unlessStopped(
            stop.signal,
            readSchema(() => pool.request()),
          ),
        ),
      ),

    runQuery: (text, options = {}) =>
      operations.run(options, (stop) => {
        const {
          timeoutMs = DEFAULT_LIMITS.timeoutMs,
          maxRows = DEFAULT_LIMITS.maxRows,
          maxBytes = DEFAULT_LIMITS.maxBytes,
        } = options;
        return withSession(stop, timeoutMs, async (session) => {
          const privileges = await unlessStopped(
            stop.signal,
            findWritePrivileges(session.pool.request()),
          );
          if (privileges.length > 0) throw new ConnectorError('write_capable');
          const transaction = new sql.Transaction(session.pool);
          // The server rolls a transaction back by itself on some errors.
          transaction.on('rollback', () => {});
          await unlessStopped(stop.signal, transaction.begin());
          try {
            // The guard parsed the statement under these settings (Q6).
            await unlessStopped(
              stop.signal,
              new sql.Request(transaction).batch(TSQL_SESSION_SETTINGS),
            );
            const stopped = stopError(stop.signal);
            if (stopped) throw stopped;
            const collector = new RowCollector(maxRows, maxBytes);
            const request = new sql.Request(transaction);
            return await stream(session, request, text, collector, stop);
          } finally {
            // Always rolled back. If it cannot be, closing the connection does it.
            await transaction.rollback().catch(() => {});
          }
        });
      }),

    close: async () => operations.close(),
  };
}
