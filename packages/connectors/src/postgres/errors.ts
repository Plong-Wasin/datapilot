import { ConnectorError, type ConnectorErrorCode } from '../errors.ts';

const SQLSTATES: Record<string, ConnectorErrorCode> = {
  '28000': 'auth_failed',
  '28P01': 'auth_failed',
  '3D000': 'database_not_found',
  '42501': 'permission_denied',
  '25006': 'read_only',
  '57014': 'timeout',
};

/** Maps a driver error to a code. Its message is read, never passed on. */
export function toConnectorError(error: unknown): ConnectorError {
  if (error instanceof ConnectorError) return error;
  const { code = '', message = '' } = (error ?? {}) as { code?: string; message?: string };
  if (/^[0-9A-Z]{5}$/.test(code) && !code.startsWith('E')) {
    return new ConnectorError(SQLSTATES[code] ?? 'query_failed', code);
  }
  if (/CERT|TLS|SSL|SIGNED/.test(code) || /certificate|SSL|TLS/i.test(message)) {
    return new ConnectorError('tls_failed');
  }
  return new ConnectorError('unreachable');
}
