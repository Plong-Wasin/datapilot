import { useState } from 'react';
import { useI18n } from '@/i18n';
import { Button } from './button';

/** Without clipboard access the text is still on the screen to select by hand. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState<string>();
  return (
    <Button
      variant="outline"
      className="justify-self-start text-foreground"
      onClick={() =>
        void navigator.clipboard?.writeText(text).then(
          () => setCopied(text),
          () => setCopied(undefined),
        )
      }
    >
      {copied === text ? t.app.copied : label}
    </Button>
  );
}
