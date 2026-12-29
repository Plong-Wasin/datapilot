import { ConnectorError, type ConnectorErrorCode } from '../errors.ts';

const NUMBERS: Record<number, ConnectorErrorCode> = {
  229: 'permission_denied',
  230: 'permission_denied',
  262: 'permission_denied',
  297: 'permission_denied',
  4060: 'database_not_found',
  18456: 'auth_failed',
};

interface DriverError {
  code?: string;
  number?: number;
  message?: string;
  originalError?: DriverError & { info?: { number?: number }; errors?: DriverError[] };
}

/** Maps a driver error to a code. Its message is read, never passed on. */
export function toConnectorError(error: unknown): ConnectorError {
  if (error instanceof ConnectorError) return error;
  const { code = '', number, message = '', originalError } = (error ?? {}) as DriverError;
  const serverNumber = number ?? originalError?.info?.number ?? originalError?.number;
  const byNumber = serverNumber === undefined ? undefined : NUMBERS[serverNumber];
  const server = serverNumber === undefined ? undefined : String(serverNumber);
  if (byNumber) return new ConnectorError(byNumber, server);
  if (code === 'ELOGIN') return new ConnectorError('auth_failed', server);
  if (code === 'ECANCEL') return new ConnectorError('cancelled');
  if (code === 'ETIMEOUT') return new ConnectorError('timeout');
  if (code === 'EREQUEST') return new ConnectorError('query_failed', server);
  if (/certificate|self.signed|SSL|TLS/i.test(message)) return new ConnectorError('tls_failed');
  return new ConnectorError('unreachable');
}
