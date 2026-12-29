import { type NetworkPolicy, resolveAddress } from '@datapilot/connectors';
import type { ModelProvider } from '@datapilot/contracts';
import type { AnyTextAdapter } from '@tanstack/ai';
import { createAnthropicChat } from '@tanstack/ai-anthropic';
import { createGeminiChat } from '@tanstack/ai-gemini';
import { createOllamaChat } from '@tanstack/ai-ollama';
import { createOpenaiChat } from '@tanstack/ai-openai';
import { createOpenRouterText } from '@tanstack/ai-openrouter';
import { ModelError } from './errors.ts';
import { type Fetch, guard } from './guard.ts';

export type ModelSpec = {
  provider: ModelProvider;
  model: string;
  apiKey?: string;
  /** The server of an Ollama-compatible provider. The contract tests point the others at stubs. */
  baseUrl?: string;
  /** Given when the address came from a user: it is checked, and the checked address dialled. */
  network?: NetworkPolicy;
};

/** Always passed, so that no adapter falls back to an address named in the environment. */
const BASE_URLS: Record<Exclude<ModelProvider, 'ollama'>, string> = {
  anthropic: 'https://api.anthropic.com',
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com',
  openrouter: 'https://openrouter.ai/api/v1',
};

/** Sends each request to an address that passed the network policy, under the server's name. */
export function pinned(network: NetworkPolicy, apiKey: string | undefined) {
  return (send: Fetch): Fetch =>
    async (input, init) => {
      const request = new Request(input as Request, init);
      const url = new URL(request.url);
      const host = url.host;
      const hostname = url.hostname.replace(/^\[(.*)\]$/, '$1');
      let address: string;
      try {
        address = await resolveAddress(hostname, network);
      } catch (error) {
        const refused = (error as { code?: string }).code === 'address_refused';
        throw new ModelError(refused ? 'address_refused' : 'unreachable');
      }
      url.hostname = address.includes(':') ? `[${address}]` : address;
      const headers = new Headers(request.headers);
      headers.set('host', host);
      // The client library may add a key of its own from the environment.
      if (apiKey) headers.set('authorization', `Bearer ${apiKey}`);
      else headers.delete('authorization');
      return send(url, {
        method: request.method,
        headers,
        body: request.body ? await request.arrayBuffer() : undefined,
        signal: request.signal,
        redirect: 'error',
        // The certificate is checked against the name, not against the address dialled.
        tls: { serverName: hostname },
      } as RequestInit);
    };
}

/** One model of one provider, behind the interface every provider shares. */
export function createModelAdapter(spec: ModelSpec): AnyTextAdapter {
  const { provider, apiKey = '' } = spec;
  // Model names are free text; the adapters type only the names they know.
  const model = spec.model as never;
  if (provider === 'ollama') {
    if (!spec.baseUrl) throw new ModelError('bad_request');
    const adapter = createOllamaChat(model, {
      baseURL: spec.baseUrl,
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
    });
    return guard(adapter, spec.network && pinned(spec.network, spec.apiKey));
  }
  // An empty key would make a library look for one in the environment.
  if (!apiKey) throw new ModelError('auth_failed');
  const baseURL = spec.baseUrl ?? BASE_URLS[provider];
  switch (provider) {
    case 'anthropic':
      return guard(createAnthropicChat(model, apiKey, { baseURL, auth: 'api-key', maxRetries: 0 }));
    case 'openai':
      return guard(
        createOpenaiChat(model, apiKey, {
          baseURL,
          maxRetries: 0,
          organization: null,
          project: null,
        }),
      );
    case 'gemini':
      return guard(createGeminiChat(model, apiKey, { baseURL, vertexai: false }));
    case 'openrouter':
      return guard(
        createOpenRouterText(model, apiKey, {
          serverURL: baseURL,
          retryConfig: { strategy: 'none' },
        }),
      );
  }
}
