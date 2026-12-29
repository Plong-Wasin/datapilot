import type { ResultData } from '@/features/answer/answer';
import { call, client } from '@/lib/api';

export type Place = { organizationId: string; workspaceId: string };

export function conversationsApi({ organizationId, workspaceId }: Place) {
  return client.api.organizations({ organizationId }).workspaces({ workspaceId });
}

export const listConversations = (place: Place) =>
  call(conversationsApi(place).conversations.get());
export const getConversation = (place: Place, conversationId: string) =>
  call(conversationsApi(place).conversations({ conversationId }).get());
export const startConversation = (place: Place, question: string) =>
  call(conversationsApi(place).conversations.post({ question }));
export const askQuestion = (place: Place, conversationId: string, question: string) =>
  call(conversationsApi(place).conversations({ conversationId }).messages.post({ question }));
export const renameConversation = (place: Place, conversationId: string, title: string) =>
  call(conversationsApi(place).conversations({ conversationId }).patch({ title }));
export const deleteConversation = (place: Place, conversationId: string) =>
  call(conversationsApi(place).conversations({ conversationId }).delete());
export const cancelRun = (place: Place, runId: string) =>
  call(conversationsApi(place).runs({ runId }).cancel.post());
export const listRunQueries = (place: Place, runId: string) =>
  call(conversationsApi(place).runs({ runId }).queries.get());
export const getConversationSetup = (place: Place) =>
  call(conversationsApi(place)['example-questions'].get());

export type Conversation = Awaited<ReturnType<typeof getConversation>>;
export type Run = Conversation['runs'][number];
export type RunQuery = Awaited<ReturnType<typeof listRunQueries>>[number];
export type ConversationSetup = Awaited<ReturnType<typeof getConversationSetup>>;

export const isActive = (run: Run | undefined) =>
  run?.status === 'queued' || run?.status === 'running';

/** The most rows the API returns at once. */
const PAGE = 1000;

/** A whole result, page by page. Access is checked again on every page. */
export async function loadResult(place: Place, resultId: string): Promise<ResultData> {
  const results = conversationsApi(place)['query-results']({ resultId });
  const first = await call(results.get({ query: { offset: 0, limit: PAGE } }));
  const rows = [...first.rows];
  while (rows.length < first.totalRows) {
    const next = await call(results.get({ query: { offset: rows.length, limit: PAGE } }));
    if (next.rows.length === 0) break;
    rows.push(...next.rows);
  }
  return { columns: first.columns, rows, truncated: first.truncated, sql: first.sql };
}

export const loadKnowledge = (place: Place, versionId: string) =>
  call(conversationsApi(place).knowledge.versions({ versionId }).get());
