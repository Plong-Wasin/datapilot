import { fill, type Messages } from '@/i18n';

/** The sentence for a code, naming what the server's message quoted. */
export function reasonText(t: Messages, code: string | null, message?: string | null): string {
  const reasons: Record<string, string> = t.dataSources.reasons;
  const text = reasons[code ?? 'internal'] ?? t.dataSources.reasons.internal;
  return fill(text, { name: message?.match(/"(.+)"/)?.[1] ?? '?' });
}
