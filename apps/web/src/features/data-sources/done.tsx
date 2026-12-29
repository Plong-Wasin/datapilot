import type { ReactNode } from 'react';
import { Page } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { Steps } from './controls';

export function SetupDone({ count, action }: { count: number; action: ReactNode }) {
  const { t } = useI18n();
  const words = t.dataSources.setup;
  return (
    <Page title={words.doneTitle}>
      <Steps current={5} />
      <p>{count > 0 ? fill(words.done, { count: String(count) }) : words.doneNone}</p>
      <div>{action}</div>
    </Page>
  );
}
