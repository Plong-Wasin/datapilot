import { FlaskConical } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorText } from '@/components/ui/states';
import { useI18n } from '@/i18n';
import { call } from '@/lib/api';
import { useAction } from '@/lib/use-action';
import { useLoad } from '@/lib/use-load';
import { type Place, sourcesApi } from './api';

/** One click to a connected sample database. Nothing shows when the server has none. */
export function SampleOffer({
  onOpened,
  ...place
}: Place & { onOpened: (id: string, ready: boolean) => void }) {
  const { t } = useI18n();
  const words = t.dataSources.sample;
  const sample = sourcesApi(place)['data-sources'].sample;
  const offered = useLoad(place.workspaceId, () => call(sample.get()));
  const { busy, error, run } = useAction();
  if (!offered.data) return null;

  return (
    <div className="grid justify-items-start gap-2">
      <Button
        variant="outline"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            const { id, ready } = await call(sample.post());
            onOpened(id, ready);
          })
        }
      >
        <FlaskConical aria-hidden />
        {busy ? words.connecting : words.try}
      </Button>
      <p className="max-w-prose text-sm text-muted-foreground">{words.sharing}</p>
      <ErrorText error={error} />
    </div>
  );
}
