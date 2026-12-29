// How an analyst tool is defined.
import type { z } from 'zod';
import type { RunTool, ToolContext } from '../agent-runs/tools.ts';

/** The version of the tool contracts: of their inputs and of what they return. */
export const TOOL_VERSION = 1;

export function tool<Input extends z.ZodType>(definition: {
  name: string;
  description: string;
  inputSchema: Input;
  run: (input: z.infer<Input>, context: ToolContext) => Promise<object>;
  remember?: (output: object) => object;
}): RunTool {
  return {
    ...definition,
    run: async (input, context) => ({
      v: TOOL_VERSION,
      ...(await definition.run(definition.inputSchema.parse(input), context)),
    }),
  };
}

/** Lower-case words of a question, Thai ones included. */
export const words = (text: string) =>
  [...new Intl.Segmenter('th', { granularity: 'word' }).segment(text.toLowerCase())]
    .filter((part) => part.isWordLike)
    .map((part) => part.segment);
