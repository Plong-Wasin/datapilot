import type { ModelChoiceEntry, ModelProvider, ModelTask } from '@datapilot/contracts';
import { call, client } from '@/lib/api';

/** The organization's models, or one workspace's when `workspaceId` is given. */
export type Scope = { organizationId: string; workspaceId?: string };

export const organizationApi = (organizationId: string) =>
  client.api.organizations({ organizationId });

const workspaceApi = (organizationId: string, workspaceId: string) =>
  organizationApi(organizationId).workspaces({ workspaceId });

export const listConnections = (organizationId: string) =>
  call(organizationApi(organizationId)['provider-connections'].get());

export const connectionApi = (organizationId: string, connectionId: string) =>
  organizationApi(organizationId)['provider-connections']({ connectionId });

export const organizationChoice = (organizationId: string) =>
  call(organizationApi(organizationId)['model-choice'].get());

export const workspaceChoice = (organizationId: string, workspaceId: string) =>
  call(workspaceApi(organizationId, workspaceId)['model-choice'].get());

export const currentModel = (organizationId: string, workspaceId: string) =>
  call(workspaceApi(organizationId, workspaceId)['current-model'].get());

export function saveChoice(scope: Scope, task: ModelTask | undefined, entries: ModelChoiceEntry[]) {
  const api = scope.workspaceId
    ? workspaceApi(scope.organizationId, scope.workspaceId)
    : organizationApi(scope.organizationId);
  return call(api['model-choice'].put({ entries }, { query: { task } }));
}

export function testModel(scope: Scope, entry: ModelChoiceEntry) {
  const api = scope.workspaceId
    ? workspaceApi(scope.organizationId, scope.workspaceId)
    : organizationApi(scope.organizationId);
  return call(api['model-test'].post(entry));
}

export type Connection = Awaited<ReturnType<typeof listConnections>>['connections'][number];
export type Choice = Awaited<ReturnType<typeof organizationChoice>>;
export type Current = Awaited<ReturnType<typeof currentModel>>;
export type TestOutcome = Awaited<ReturnType<typeof testModel>>;

/** A saved connection, or the platform's access to a provider, as one choosable thing. */
export type Access = {
  value: string;
  label: string;
  provider: ModelProvider;
  ref: ModelChoiceEntry['connection'];
};

export const accessValue = (ref: ModelChoiceEntry['connection']) =>
  'connectionId' in ref ? `connection:${ref.connectionId}` : `platform:${ref.platform}`;
