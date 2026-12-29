import { ConnectorError } from './errors.ts';
import type { NetworkPolicy } from './network.ts';

/**
 * `verify` checks the certificate against the host name. `unverified` encrypts without checking,
 * and `off` does not encrypt queries. Both are explicit choices (D7).
 */
export type TlsMode = 'verify' | 'unverified' | 'off';

export interface ConnectorSettings {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  /** Defaults to `verify`. */
  tls?: TlsMode;
  /** Certificate authority in PEM form, when the server's is not publicly trusted. */
  ca?: string;
}

export interface ConnectorOptions {
  network?: NetworkPolicy;
}

export interface OperationOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface QueryOptions extends OperationOptions {
  maxRows?: number;
  /** Cap on the size of the rows as JSON. */
  maxBytes?: number;
}

export type WritePrivilegeKind =
  | 'superuser'
  | 'role_membership'
  | 'table_grant'
  | 'schema_create'
  | 'role_create'
  | 'database_create'
  | 'impersonate'
  | 'administration';

export interface WritePrivilege {
  kind: WritePrivilegeKind;
  /** The database's own name for it, such as `INSERT`, `db_datawriter` or `sysadmin`. */
  privilege: string;
  /** What it applies to, when it is not the whole server or database. */
  object: string | null;
}

export interface ConnectionReport {
  serverVersion: string;
  canWrite: boolean;
  writePrivileges: WritePrivilege[];
}

export type ObjectKind = 'table' | 'view' | 'foreign_table' | 'synonym';

export interface SchemaColumn {
  name: string;
  /** The type as the database names it. */
  dataType: string;
  nullable: boolean;
  comment: string | null;
}

export interface ForeignKey {
  name: string;
  columns: string[];
  referencedSchema: string;
  referencedTable: string;
  referencedColumns: string[];
}

export interface SchemaObject {
  schema: string;
  name: string;
  kind: ObjectKind;
  comment: string | null;
  /** From the database's statistics. `null` when it has none. */
  rowEstimate: number | null;
  columns: SchemaColumn[];
  primaryKey: string[];
  foreignKeys: ForeignKey[];
}

export type LogicalType =
  | 'boolean'
  | 'integer'
  | 'bigint'
  | 'decimal'
  | 'float'
  | 'string'
  | 'date'
  | 'time'
  | 'timestamp'
  | 'timestamptz'
  | 'uuid'
  | 'binary'
  | 'json'
  | 'other';

export interface ResultColumn {
  name: string;
  type: LogicalType;
}

/** `bigint` and `decimal` values are strings, so that no digit is lost. */
export type Value = string | number | boolean | null;

export interface QueryResult {
  columns: ResultColumn[];
  rows: Value[][];
  /** True when the row or byte cap stopped the read. */
  truncated: boolean;
}

export interface Connector {
  testConnection(options?: OperationOptions): Promise<ConnectionReport>;
  readSchema(options?: OperationOptions): Promise<SchemaObject[]>;
  /** Runs one statement that the SQL guard has already accepted. */
  runQuery(sql: string, options?: QueryOptions): Promise<QueryResult>;
  /** Stops what is running and refuses further use. */
  close(): Promise<void>;
}

export const DEFAULT_LIMITS = { timeoutMs: 30_000, maxRows: 1000, maxBytes: 5 * 1024 * 1024 };

/** Keeps rows until a cap is reached. */
export class RowCollector {
  readonly rows: Value[][] = [];
  truncated = false;
  private bytes = 0;

  constructor(
    private readonly maxRows: number,
    private readonly maxBytes: number,
  ) {}

  /** Returns false when the row does not fit, and the read must stop. */
  add(row: Value[]): boolean {
    if (this.truncated) return false;
    this.bytes += Buffer.byteLength(JSON.stringify(row));
    if (this.rows.length >= this.maxRows || this.bytes > this.maxBytes) {
      this.truncated = true;
      return false;
    }
    this.rows.push(row);
    return true;
  }

  /**
   * Bytes a server may send before the read is stopped, so that one huge value
   * cannot fill memory before its row is complete.
   */
  get wireLimit(): number {
    return this.maxBytes * 4 + 1024 * 1024;
  }
}

/** Why an operation was stopped. `limit` is a cap, which is not an error. */
export type StopReason = 'timeout' | 'cancelled' | 'closed' | 'limit';

/** One stop signal per operation, fed by the timeout, the caller's signal, caps and `close`. */
export class Operations {
  private readonly active = new Set<AbortController>();
  private closed = false;

  async run<T>(options: OperationOptions, work: (stop: AbortController) => Promise<T>): Promise<T> {
    if (this.closed) throw new ConnectorError('closed');
    if (options.signal?.aborted) throw new ConnectorError('cancelled');
    const stop = new AbortController();
    const cancel = () => stop.abort('cancelled' satisfies StopReason);
    const timer = setTimeout(
      () => stop.abort('timeout' satisfies StopReason),
      options.timeoutMs ?? DEFAULT_LIMITS.timeoutMs,
    );
    options.signal?.addEventListener('abort', cancel, { once: true });
    this.active.add(stop);
    try {
      return await work(stop);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', cancel);
      this.active.delete(stop);
    }
  }

  close(): void {
    this.closed = true;
    for (const stop of this.active) stop.abort('closed' satisfies StopReason);
  }
}

/** The error for a stopped operation, or `undefined` when it was not stopped by one. */
export function stopError(signal: AbortSignal): ConnectorError | undefined {
  const reason = signal.reason as StopReason | undefined;
  return signal.aborted && reason !== 'limit' && reason ? new ConnectorError(reason) : undefined;
}

/** Rejects as soon as the operation is stopped, for steps that take no signal of their own. */
export function unlessStopped<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const stopped = () => reject(stopError(signal));
    if (signal.aborted) stopped();
    else signal.addEventListener('abort', stopped, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stopped));
  });
}
