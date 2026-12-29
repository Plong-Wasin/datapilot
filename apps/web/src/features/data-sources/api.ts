import { call, client, type Wire } from '@/lib/api';

/** Where a screen of this workspace is. */
export type Place = { organizationId: string; workspaceId: string };

export function sourcesApi({ organizationId, workspaceId }: Place) {
  return client.api.organizations({ organizationId }).workspaces({ workspaceId });
}

export const listSources = (place: Place) => call(sourcesApi(place)['data-sources'].get());

export const sourceApi = (place: Place, dataSourceId: string) =>
  sourcesApi(place)['data-sources']({ dataSourceId });

export type SourceSummary = Awaited<ReturnType<typeof listSources>>[number];
export type SourceType = SourceSummary['type'];
export type SourceStatus = SourceSummary['status'];

type Source = ReturnType<typeof sourceApi>;
type Data<T> = T extends (...args: never[]) => Promise<{ data: infer D }>
  ? Wire<NonNullable<D>>
  : never;
export type SourceDetails = Data<Source['get']>;
export type Sync = Data<Source['syncs']['get']>[number];
export type Schema = Data<Source['schema']['get']>;
export type AllowedTable = Data<Source['allowed-tables']['get']>[number];
export type TestResult = Data<Source['test']['post']>;
export type Execution = Data<Source['queries']['post']>;

export const syncOpen = (sync: Sync | undefined) =>
  sync?.status === 'queued' || sync?.status === 'running';
