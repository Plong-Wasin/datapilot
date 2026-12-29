import type { ModelMessage } from '@tanstack/ai';

/** `undefined` for text that is not JSON: a model wrote parts of what is read back here. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The messages of a stored transcript. One that cannot be read counts as empty. */
export function readTranscript(transcript: string | null): ModelMessage[] {
  const messages = parseJson(transcript ?? '[]');
  const readable =
    Array.isArray(messages) && messages.every((each) => typeof each?.role === 'string');
  return readable ? messages : [];
}

/**
 * The rule for long histories: a conversation is cut by whole exchanges, an exchange being one
 * question with everything its run added. The newest exchanges are kept while their JSON fits
 * `maxChars`, and the first that does not fit drops along with all older ones. The new question
 * is always sent. A tool call and its result are in one exchange, so they are never split.
 */
export function fitHistory(
  exchanges: ModelMessage[][],
  question: ModelMessage,
  maxChars: number,
): ModelMessage[] {
  let size = 0;
  let from = exchanges.length;
  while (from > 0) {
    size += JSON.stringify(exchanges[from - 1]).length;
    if (size > maxChars) break;
    from -= 1;
  }
  return [...exchanges.slice(from).flat(), question];
}
