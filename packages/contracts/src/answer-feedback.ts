import { z } from 'zod';

export const feedbackReason = z.enum(['definition', 'table_filter', 'missing', 'other']);

/** “Was this right?” about one answer. “Wrong” names why, in one tap. */
export const answerFeedbackInput = z.discriminatedUnion('verdict', [
  z.object({ verdict: z.literal('right') }),
  z.object({
    verdict: z.literal('wrong'),
    reason: feedbackReason,
    note: z.string().trim().max(2000).optional(),
  }),
]);

export type FeedbackReason = z.infer<typeof feedbackReason>;
export type AnswerFeedbackInput = z.input<typeof answerFeedbackInput>;
