// A refusal of the server in the reader's words: its reason translated, what it names kept.
import { fill, type Messages } from '@/i18n';
import { ApiError } from '@/lib/api';

export function refusalText(t: Messages, error: unknown): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  const table =
    error.code === 'SQL_REFUSED'
      ? t.knowledge.sqlRefusals
      : error.code === 'KNOWLEDGE_REFERENCE'
        ? t.knowledge.referenceRefusals
        : undefined;
  const message = table?.[error.details?.reason ?? ''];
  return message && fill(message, { name: error.details?.name ?? '' });
}
