import type { ReactNode } from 'react';
import { ErrorText, Loading } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import type { Loaded } from '@/lib/use-load';

export function ConversationList({
  loaded,
  link,
}: {
  loaded: Loaded<{ id: string; title: string }[]>;
  link: (id: string, title: string) => ReactNode;
}) {
  const { t } = useI18n();
  let body: ReactNode;
  if (loaded.error) body = <ErrorText error={loaded.error} />;
  else if (!loaded.data) body = <Loading />;
  else if (loaded.data.length === 0) {
    body = <p className="text-muted-foreground">{t.conversations.listEmpty}</p>;
  } else {
    body = (
      <ul className="grid gap-1">
        {loaded.data.map((conversation) => (
          <li key={conversation.id} className="min-w-0">
            {link(conversation.id, conversation.title)}
          </li>
        ))}
      </ul>
    );
  }
  return (
    <nav aria-label={t.conversations.list} className="grid content-start gap-2">
      <h2 className="text-lg font-semibold">{t.conversations.list}</h2>
      {body}
    </nav>
  );
}
