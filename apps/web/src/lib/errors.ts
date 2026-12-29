import type { Messages } from '@/i18n';
import { ApiError } from './api';

/** The sentence to show for a failure, in the reader's language. */
export function errorMessage(t: Messages, error: unknown): string {
  const code = error instanceof ApiError ? error.code : 'generic';
  const messages: Record<string, string> = t.errors;
  return messages[code] ?? t.errors.generic;
}
