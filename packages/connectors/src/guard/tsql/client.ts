/** Talks to the internal parser service. Whatever goes wrong there refuses the statement. */
import { Refusal } from '../messages.ts';
import type { ParserService } from '../types.ts';

const DEFAULT_TIMEOUT_MS = 2000;

interface ParseResponse {
  tree: unknown;
  errors: { message: string; line: number; column: number }[];
  batchSeparators: number;
}

export async function parseTsql(sql: string, service: ParserService): Promise<unknown> {
  const timeoutMs = service.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let body: ParseResponse;
  try {
    const response = await fetch(new URL('/parse', service.url), {
      method: 'POST',
      headers: { 'content-type': 'text/plain; charset=utf-8' },
      body: sql,
      signal: AbortSignal.timeout(timeoutMs),
      redirect: 'error',
    });
    if (response.status === 413) throw new Refusal('too_long');
    if (!response.ok) {
      throw new Refusal('parser_unavailable', `answered with status ${response.status}`);
    }
    body = (await response.json()) as ParseResponse;
  } catch (error) {
    if (error instanceof Refusal) throw error;
    const late = error instanceof Error && error.name === 'TimeoutError';
    throw new Refusal(
      'parser_unavailable',
      late ? `did not answer within ${timeoutMs} ms` : 'could not be reached',
    );
  }

  if (!Array.isArray(body?.errors) || typeof body.batchSeparators !== 'number') {
    throw new Refusal('parser_unavailable', 'gave an answer that cannot be read');
  }
  const [error] = body.errors;
  if (error) {
    // Line 0 marks the parser's own limits rather than a mistake in the text.
    if (error.line === 0) throw new Refusal('too_long');
    throw new Refusal('syntax', `${error.message} Line ${error.line}, column ${error.column}`);
  }
  if (body.batchSeparators > 0) throw new Refusal('unsupported', 'GO');
  return body.tree;
}
