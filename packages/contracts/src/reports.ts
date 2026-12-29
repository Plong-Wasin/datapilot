import { z } from 'zod';

const title = z.string().trim().min(1).max(120);

/** `runId` names the answer to keep: one of the person's own. */
export const reportInput = z.object({ runId: z.string(), title });
export const reportTitleInput = z.object({ title });

/** Why the rows of a report are hidden (D-2). */
export type ReportHidden = 'table_not_allowed' | 'data_source_removed' | 'data_source_changed';
