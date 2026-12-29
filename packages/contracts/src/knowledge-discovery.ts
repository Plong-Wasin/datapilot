export const KNOWLEDGE_DISCOVERY_QUEUE = 'knowledge-discovery';
/** The payload holds ids only. */
export type KnowledgeDiscoveryJob = { discoveryId: string };
/** A discovery costs model calls: it is not tried again by the queue. */
export const KNOWLEDGE_DISCOVERY_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: true,
} as const;
