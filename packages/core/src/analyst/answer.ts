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

const citesKnowledge = (element: Element): boolean =>
  element.typeName === 'KnowledgeCard' ||
  (Array.isArray(element.props.children) &&
    element.props.children.filter(isElement).some(citesKnowledge));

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

/** Each number of a text as it is compared: Thai digits as Arabic ones, no thousands commas. */
const numbers = (text: string) =>
  (
    text
      .normalize('NFKC')
      .replace(/[๐-๙]/g, (digit) => String(digit.charCodeAt(0) - 0x0e50))
      .match(/\p{Nd}+(?:[.,]\p{Nd}+)*/gu) ?? []
  ).map((found) => found.replaceAll(',', ''));

const wordsOf = ({ typeName, props }: Element): string[] => {
  if (typeName === 'Text') return [String(props.text)];
  return Array.isArray(props.children) ? props.children.filter(isElement).flatMap(wordsOf) : [];
};

const cardsOf = ({ typeName, props }: Element): string[] => {
  if (typeName === 'KnowledgeCard') return [String(props.versionId)];
  return Array.isArray(props.children) ? props.children.filter(isElement).flatMap(cardsOf) : [];
};

/** What an answer's words may take numbers from when it has no result to point to. */
export type Stated = {
  question: string;
  /** The text of each of these definitions. */
  definitions: (versionIds: string[]) => Promise<string[]>;
};

/** Without a result, a number is a claim nobody can check unless someone said it (R6). */
async function refuseOwnNumbers(root: Element, stated: Stated) {
  const known = new Set(
    [stated.question, ...(await stated.definitions(cardsOf(root)))].flatMap(numbers),
  );
  // The numbers of a numbered list count its lines only.
  const said = wordsOf(root).map((text) => text.replace(/^[ \t]*\d{1,2}[.)][ \t]/gm, ''));
  const own = said.flatMap(numbers).filter((number) => !known.has(number));
  if (own.length > 0) {
    throw refuse([
      {
        message: `it states ${own.join(', ')} without a query result. State only numbers of the cited definition or of the question, or query and cite the result`,
      },
    ]);
  }
}

/**
 * Throws unless the program is valid, cites a result or a definition the run used, and every
 * result it cites can be read now.
 */
export async function checkAnswer(
  program: string,
  read: (resultId: string) => Promise<CitedResult | undefined>,
  knowledgeVersionIds: ReadonlySet<string>,
  stated: Stated,
): Promise<void> {
  const shape = validateProgram(program);
  if (!shape.ok) throw refuse(shape.refusals);
  const ids = citedIds(shape.root, new Set());
  if (ids.size === 0 && !citesKnowledge(shape.root)) {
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
  const checked = validateProgram(program, { results, knowledgeVersionIds });
  if (!checked.ok) throw refuse(checked.refusals);
  if (ids.size === 0) await refuseOwnNumbers(checked.root, stated);
}

/** A program that only says something: a question back, or a limit. */
export function textProgram(markdown: string): string {
  const program = `root = Stack([message])\nmessage = Text(${JSON.stringify(markdown)})`;
  const checked = validateProgram(program);
  if (!checked.ok) throw refuse(checked.refusals);
  return program;
}
