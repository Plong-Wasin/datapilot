import type { ModelProvider } from '@datapilot/contracts';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { fill, useI18n } from '@/i18n';

/** Where each provider's own documentation says a key is made. A local server has no such page. */
const KEY_PAGES: Partial<Record<ModelProvider, string>> = {
  anthropic: 'https://platform.claude.com/keys/api-keys',
  openai: 'https://platform.openai.com/api-keys',
  gemini: 'https://aistudio.google.com/apikey',
  openrouter: 'https://openrouter.ai/keys',
};

export function KeyLink({ provider }: { provider: ModelProvider }) {
  const { t } = useI18n();
  const href = KEY_PAGES[provider];
  if (!href) return null;
  return (
    <Button asChild variant="link" className="justify-self-start">
      <a href={href} target="_blank" rel="noreferrer">
        {fill(t.models.getKey, { provider: t.models.providers[provider] })}
        <ExternalLink aria-hidden />
      </a>
    </Button>
  );
}
