import { z } from 'zod';

export const KNOWLEDGE_DISCOVERY_QUEUE = 'knowledge-discovery';
/** The payload holds ids only. */
export type KnowledgeDiscoveryJob = { discoveryId: string };
/** A discovery costs model calls: it is not tried again by the queue. */
export const KNOWLEDGE_DISCOVERY_JOB_OPTIONS = {
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: true,
} as const;
/** What the proposals of a discovery are written in: the language of who started it. */
export const discoveryStartInput = z.object({ language: z.enum(['en', 'th']).default('en') });
export type DiscoveryLanguage = z.output<typeof discoveryStartInput>['language'];
