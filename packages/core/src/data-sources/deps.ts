import { lookup } from 'node:dns/promises';
import {
  ConnectorError,
  type ConnectorType,
  createConnector,
  type Dialect,
  type NetworkPolicy,
  type ParserService,
} from '@datapilot/connectors';
import type { Env } from '@datapilot/contracts/env';
import type { dataSources } from '@datapilot/db';
import type { Db } from '../access/load.ts';
import { createKeyring, decryptSecret, type Keyring } from '../secrets/index.ts';

export type Limits = {
  queryTimeoutMs: number;
  maxRows: number;
  maxBytes: number;
  /** Concurrent queries per data source. */
  concurrency: number;
  /** How long a query over the cap waits before it is refused. */
  slotWaitMs: number;
  resultTtlMs: number;
  testTimeoutMs: number;
  syncTimeoutMs: number;
  /**
   * A running sync that has not reported for this long can be taken over, and is closed as dead
   * after three times this.
   */
  syncStaleMs: number;
};

export const DEFAULT_DATA_LIMITS: Limits = {
  queryTimeoutMs: 30_000,
  maxRows: 1000,
  maxBytes: 5 * 1024 * 1024,
  concurrency: 4,
  slotWaitMs: 5000,
  resultTtlMs: 86_400_000,
  testTimeoutMs: 10_000,
  syncTimeoutMs: 300_000,
  syncStaleMs: 60_000,
};

/** What the data source functions need from the process they run in. */
export type DataDeps = {
  db: Db;
  keyring: Keyring;
  network: () => Promise<NetworkPolicy>;
  parser?: ParserService;
  limits: Limits;
  /** The bundled sample database, when there is one. Holds its password: never shown or logged. */
  sample?: string;
};

/**
 * DataPilot's own services are refused as data sources unless the operator lists their address
 * (D6). Names are resolved each time, since a service may move to another address.
 */
export function networkPolicy(allow: string[], ownServices: string[]) {
  return async (): Promise<NetworkPolicy> => {
    const found = await Promise.all(
      ownServices.map(async (service) => {
        const host = new URL(service).hostname.replace(/^\[(.*)\]$/, '$1');
        // A name that does not resolve cannot be dialled either.
        return lookup(host, { all: true }).catch(() => []);
      }),
    );
    return { allow, deny: found.flat().map(({ address }) => address.replace(/%.*$/, '')) };
  };
}

export function createDataDeps(env: Env, db: Db): DataDeps {
  return {
    db,
    keyring: createKeyring(env),
    network: networkPolicy(
      env.DATASOURCE_ALLOWED_ADDRESSES,
      [env.DATABASE_URL, env.REDIS_URL, env.SQL_PARSER_URL].filter((url) => url !== undefined),
    ),
    parser: env.SQL_PARSER_URL ? { url: env.SQL_PARSER_URL } : undefined,
    sample: env.SAMPLE_DATA_SOURCE_URL,
    limits: {
      ...DEFAULT_DATA_LIMITS,
      concurrency: env.QUERY_CONCURRENCY,
      resultTtlMs: env.RESULT_TTL_SECONDS * 1000,
    },
  };
}

/** The one place a kind of database is mapped to the SQL guard's dialect. */
export const DIALECTS: Record<ConnectorType, Dialect> = {
  postgresql: 'postgres',
  sqlserver: 'tsql',
};

export const secretContext = (dataSourceId: string) => `data-source:${dataSourceId}`;

export class CredentialError extends Error {
  readonly code = 'credential_unreadable';
  constructor() {
    super('The saved password cannot be read. Enter it again.');
  }
}

/** A connector for a saved data source. The caller closes it. */
export async function openConnector(deps: DataDeps, source: typeof dataSources.$inferSelect) {
  let password: string;
  try {
    password = decryptSecret(deps.keyring, source.passwordCiphertext, secretContext(source.id));
  } catch {
    throw new CredentialError();
  }
  const { type, host, port, database, user, tls, ca } = source;
  return createConnector(
    type,
    { host, port, database, user, password, tls, ca: ca ?? undefined },
    { network: await deps.network() },
  );
}

/** A code and a message that are safe to store and show (D5). */
export function cleanError(error: unknown): { code: string; message: string } {
  if (error instanceof ConnectorError || error instanceof CredentialError) {
    return { code: error.code, message: error.message };
  }
  return { code: 'internal', message: 'Something went wrong' };
}
