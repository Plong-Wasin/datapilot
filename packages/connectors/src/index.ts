import { createPostgresConnector } from './postgres/index.ts';
import { createSqlServerConnector } from './sqlserver/index.ts';
import type { Connector, ConnectorOptions, ConnectorSettings } from './types.ts';

export * from './errors.ts';
export * from './guard/index.ts';
export * from './network.ts';
export type * from './types.ts';

/** The registry: a new connector adds its folder and one line here. */
const connectors = {
  postgresql: createPostgresConnector,
  sqlserver: createSqlServerConnector,
} satisfies Record<string, (settings: ConnectorSettings, options: ConnectorOptions) => Connector>;

export type ConnectorType = keyof typeof connectors;

export const connectorTypes = Object.keys(connectors) as ConnectorType[];

export function createConnector(
  type: ConnectorType,
  settings: ConnectorSettings,
  options: ConnectorOptions = {},
): Connector {
  return connectors[type](settings, options);
}
