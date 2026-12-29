import { z } from 'zod';

export const MODEL_PROVIDERS = ['anthropic', 'openai', 'gemini', 'openrouter', 'ollama'] as const;
/** The kinds of work that can each have their own model. */
export const MODEL_TASKS = ['analysis', 'title', 'discovery', 'refinement'] as const;

export const modelProvider = z.enum(MODEL_PROVIDERS);
export const modelTask = z.enum(MODEL_TASKS);
export type ModelProvider = z.infer<typeof modelProvider>;
export type ModelTask = z.infer<typeof modelTask>;

/** A price is optional data with where and when it was read. Unknown is `null`, never zero. */
export type ModelPrice = {
  inputPerMillion: number;
  outputPerMillion: number;
  currency: 'USD';
  source: string;
  date: string;
};
export type SuggestedModel = { model: string; price: ModelPrice | null };

const suggested = (...models: string[]): SuggestedModel[] =>
  models.map((model) => ({ model, price: null }));

/**
 * A short list for the picker; any other name can be typed. The names come from the model lists
 * of the installed TanStack AI adapters.
 */
export const SUGGESTED_MODELS: Record<ModelProvider, SuggestedModel[]> = {
  anthropic: suggested('claude-sonnet-5-6', 'claude-opus-5-6', 'claude-haiku-5-5'),
  openai: suggested('gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna'),
  gemini: suggested('gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-pro-preview'),
  openrouter: suggested('anthropic/claude-sonnet-5.6', 'google/gemini-3.8-flash'),
  ollama: suggested(),
};

const name = z.string().trim().min(1).max(100);
const apiKey = z.string().trim().min(1).max(1024);
/** Only an Ollama-compatible server has an address of its own. */
const baseUrl = z
  .url({ protocol: /^https?$/ })
  .max(500)
  .refine((value) => {
    const url = new URL(value);
    return !url.username && !url.password && !url.search && !url.hash;
  }, 'must not hold credentials, a query or a fragment');

export const providerConnectionInput = z
  .object({ name, provider: modelProvider, apiKey: apiKey.optional(), baseUrl: baseUrl.optional() })
  .refine((input) => (input.provider === 'ollama') === (input.baseUrl !== undefined), {
    message: 'baseUrl is for Ollama-compatible servers, which need one',
    path: ['baseUrl'],
  })
  .refine((input) => input.provider === 'ollama' || input.apiKey !== undefined, {
    message: 'an API key is required',
    path: ['apiKey'],
  });

/** The provider cannot change. `apiKey: null` removes the key of an Ollama-compatible server. */
export const providerConnectionUpdateInput = z
  .object({ name, apiKey: apiKey.nullable(), baseUrl })
  .partial();

/** A saved connection, by id, or the platform's own access to a provider. */
export const connectionRef = z.union([
  z.object({ connectionId: z.string() }),
  z.object({ platform: modelProvider }),
]);

export const modelChoiceEntry = z.object({
  connection: connectionRef,
  model: z.string().trim().min(1).max(200),
});

/** In order: the first is used, the next takes over when a provider fails. Empty removes it. */
export const modelChoiceInput = z.object({ entries: z.array(modelChoiceEntry).max(5) });

export const modelChoiceQuery = z.object({ task: modelTask.optional() });

export const modelTestInput = modelChoiceEntry;

export type ProviderConnectionInput = z.infer<typeof providerConnectionInput>;
export type ProviderConnectionUpdateInput = z.infer<typeof providerConnectionUpdateInput>;
export type ConnectionRef = z.infer<typeof connectionRef>;
export type ModelChoiceEntry = z.infer<typeof modelChoiceEntry>;
