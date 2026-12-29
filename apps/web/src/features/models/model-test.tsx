import type { ModelChoiceEntry } from '@datapilot/contracts';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ErrorText } from '@/components/ui/states';
import { fill, useI18n } from '@/i18n';
import { useAction } from '@/lib/use-action';
import { type Scope, type TestOutcome, testModel } from './api';

/** One small request to one model, with what it may cost said beside the button. */
export function ModelTest({
  scope,
  entry,
  onTested,
  beside,
}: {
  scope: Scope;
  entry: ModelChoiceEntry;
  onTested?: (entry: ModelChoiceEntry, outcome: TestOutcome) => void;
  /** Another control of the same line, drawn in the row of the button. */
  beside?: ReactNode;
}) {
  const { t } = useI18n();
  const words = t.models.test;
  const action = useAction();
  // Kept with what was tested, so that an edited line does not keep the old line's result.
  const [tested, setTested] = useState<{ of: string; outcome: TestOutcome }>();
  const of = JSON.stringify(entry);
  const outcome = tested?.of === of ? tested.outcome : undefined;
  const model = entry.model.trim();

  return (
    <div className="grid justify-items-start gap-2">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          disabled={action.busy || !model}
          aria-label={model ? fill(words.runNamed, { model }) : undefined}
          onClick={() =>
            void action.run(async () => {
              setTested(undefined);
              const answer = await testModel(scope, entry);
              setTested({ of, outcome: answer });
              onTested?.(entry, answer);
            })
          }
        >
          {action.busy ? words.running : words.run}
        </Button>
        {beside}
      </div>
      <p className="text-sm text-muted-foreground">{words.cost}</p>
      <ErrorText error={action.error} />
      {outcome?.ok ? (
        <p role="status" className="flex gap-2">
          <CircleCheck aria-hidden className="mt-1 size-4 shrink-0 text-primary" />
          {fill(words.ok, { model })}
        </p>
      ) : null}
      {outcome && !outcome.ok ? (
        <p role="alert" className="flex gap-2 text-destructive">
          <CircleAlert aria-hidden className="mt-1 size-4 shrink-0" />
          {words.reasons[outcome.code]}
        </p>
      ) : null}
    </div>
  );
}
