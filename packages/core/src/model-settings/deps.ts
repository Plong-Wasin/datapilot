import type { NetworkPolicy } from '@datapilot/connectors';
import type { ModelProvider } from '@datapilot/contracts';
import type { Env } from '@datapilot/contracts/env';
import type { Db } from '../access/load.ts';
import { networkPolicy } from '../data-sources/deps.ts';
import { createKeyring, type Keyring } from '../secrets/index.ts';

/** The operator's own access to a provider. */
export type PlatformAccess = { apiKey?: string; baseUrl?: string };

/** What the model functions need from the process they run in. */
export type ModelDeps = {
  db: Db;
  keyring: Keyring;
  /** The addresses an organization's Ollama server may not have, and those it may after all. */
  network: () => Promise<NetworkPolicy>;
  platform: Partial<Record<ModelProvider, PlatformAccess>>;
};

export function createModelDeps(env: Env, db: Db): ModelDeps {
  const platform: ModelDeps['platform'] = {};
  const keys = {
    anthropic: env.PLATFORM_ANTHROPIC_API_KEY,
    openai: env.PLATFORM_OPENAI_API_KEY,
    gemini: env.PLATFORM_GEMINI_API_KEY,
    openrouter: env.PLATFORM_OPENROUTER_API_KEY,
  } as const;
  for (const [provider, apiKey] of Object.entries(keys)) {
    if (apiKey) platform[provider as keyof typeof keys] = { apiKey };
  }
  if (env.PLATFORM_OLLAMA_BASE_URL) {
    platform.ollama = {
      baseUrl: env.PLATFORM_OLLAMA_BASE_URL,
      apiKey: env.PLATFORM_OLLAMA_API_KEY,
    };
  }
  return {
    db,
    keyring: createKeyring(env),
    network: networkPolicy(
      env.MODEL_ALLOWED_ADDRESSES,
      [env.DATABASE_URL, env.REDIS_URL, env.SQL_PARSER_URL].filter((url) => url !== undefined),
    ),
    platform,
  };
}
