/** Fixed, clean messages. Driver text never leaves the connector (D5). */
const MESSAGES = {
  address_refused: 'The host resolves to an address that DataPilot is not allowed to connect to.',
  unreachable: 'The database server could not be reached.',
  tls_failed: 'A verified TLS connection to the database server could not be established.',
  auth_failed: 'The database server refused the user name or password.',
  database_not_found: 'The database does not exist or cannot be opened.',
  permission_denied: 'The database credential has no permission for this.',
  write_capable: 'The database credential can write, so queries are refused.',
  read_only: 'The statement tried to write, and data sources are read-only.',
  timeout: 'The database operation took too long and was stopped.',
  cancelled: 'The database operation was cancelled.',
  query_failed: 'The database server rejected the query.',
  closed: 'The connector is closed.',
} as const;

export type ConnectorErrorCode = keyof typeof MESSAGES;

export class ConnectorError extends Error {
  override name = 'ConnectorError';

  constructor(
    readonly code: ConnectorErrorCode,
    /** SQLSTATE or server error number. Carries no customer data. */
    readonly serverCode?: string,
  ) {
    super(MESSAGES[code]);
  }
}
