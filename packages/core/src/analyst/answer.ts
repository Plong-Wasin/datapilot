// The check every answer passes before it is kept: a program that cites only results the actor
// can still read in this conversation (R6).
import {
  type CitedResult,
  type Element,
  isElement,
  type Refusal,
  validateProgram,
} from '@datapilot/answer-ui';
import { AppError } from '../errors.ts';

const refuse = (refusals: Pick<Refusal, 'message'>[]) =>
  new AppError(
    422,
    'ANSWER_REFUSED',
    `The answer was not accepted: ${refusals.map((each) => each.message).join('; ')}. Correct it and call the tool again.`,
  );

function citedIds(element: Element, found: Set<string>): Set<string> {
  const { resultId, baseResultId, resultIds, children } = element.props;
  for (const id of [resultId, baseResultId, ...(Array.isArray(resultIds) ? resultIds : [])]) {
    if (typeof id === 'string') found.add(id);
  }
  if (Array.isArray(children)) {
    for (const child of children) if (isElement(child)) citedIds(child, found);
  }
  return found;
}

/** Throws unless the program is valid and every result it cites can be read now. */
export async function checkAnswer(
  program: string,
  read: (resultId: string) => Promise<CitedResult | undefined>,
): Promise<void> {
  const shape = validateProgram(program);
  if (!shape.ok) throw refuse(shape.refusals);
  const ids = citedIds(shape.root, new Set());
  if (ids.size === 0) {
    throw refuse([
      {
        message:
          'it cites no query result. Cite one, or use "limit" to say what you cannot answer, or ask_person',
      },
    ]);
  }
  const results = new Map<string, CitedResult>();
  for (const id of ids) {
    const found = await read(id);
    if (found) results.set(id, found);
  }
  const checked = validateProgram(program, { results, knowledgeIds: new Set() });
  if (!checked.ok) throw refuse(checked.refusals);
}

/** A program that only says something: a question back, or a limit. */
export function textProgram(markdown: string): string {
  const program = `root = Stack([message])\nmessage = Text(${JSON.stringify(markdown)})`;
  const checked = validateProgram(program);
  if (!checked.ok) throw refuse(checked.refusals);
  return program;
}
